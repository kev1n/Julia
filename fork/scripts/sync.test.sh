#!/bin/bash
# sync.sh in a scratch upstream and fork, with the checks, builds, agent chat and gh stubbed:
# it follows numbered releases, survives a broken upload, continues an unfinished auto-fix run
# the next day, ships although a commit is merged meanwhile, folds many commits, and opens the
# issue even when its first fetch fails.
#   fork/scripts/sync.test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
node_bin=$(node -p process.execPath) # a version manager's shim needs the real HOME
export HOME="$tmp/home" STUB_TMP="$tmp" T3CODE_SYNC_RETRY_SECONDS=0
export GIT_CONFIG_NOSYSTEM=1 GIT_EDITOR=true
bin="$HOME/.local/share/vite-plus/bin" # sync.sh puts it first on PATH
mkdir -p "$bin" "$HOME/.config/julia" && ln -s "$node_bin" "$bin/node"
printf 'fork_repo=example/fork\nartifacts_url=https://build.example\nversion_label=fork\n' > "$HOME/.config/julia/fork.env"
git config --global user.name t && git config --global user.email t@example.com
git config --global init.defaultBranch main && git config --global advice.detachedHead false
git config --global "url.$tmp/private.git.insteadOf" https://github.com/example/fork.git
real_git=$(command -v git)
gh() { echo "gh $*" >> "$STUB_TMP/calls"; }
export -f gh

status=0
fail() { echo "FAIL: $1"; printf 'output:\n%s\ncalls:\n%s\n' "$out" "$(cat "$tmp/calls" 2>/dev/null)"; status=1; }
sync() { : > "$tmp/calls"; out=$(/bin/bash "$repo/fork/scripts/sync.sh" "$@" 2>&1); }
tomorrow() { rm -f "$HOME/t3-fork/upstream-checked"; }
published() { grep -q '^gh release edit' "$tmp/calls"; }
fork_base() { git -C "$repo" fetch -q origin && git -C "$repo" describe --tags --abbrev=0 --match 'v*-nightly.*' origin/main; }

# A first fetch that fails still opens or updates the issue, before the script knows the fork head.
repo="$tmp/broken"
mkdir -p "$repo/fork/scripts" && install -m 755 "$here/sync.sh" "$repo/fork/scripts/" && cp "$here/fork.env" "$repo/fork/scripts/"
git init -q "$repo" && git -C "$repo" remote add origin "$tmp/missing"
sync
case "$out" in *"unbound variable"*) fail "the failure path read an unset variable" ;; esac
grep -q '^gh issue \(create\|comment\)' "$tmp/calls" || fail "no issue was opened or updated"

# Upstream: the fork sits on nightly 1. Nightly 2 is the numbered release, nightly 3 is newer.
up="$tmp/upstream"
git init -q "$up" && cd "$up" && mkdir -p apps/server
echo '{"version":"0.1.0"}' > apps/server/package.json
commit() { echo "$2" > "$1" && git add -A && git commit -qm "$3"; }
commit shared.txt one 'upstream one' && git tag v0.1.1-nightly.20260101.1
git init -q --bare "$tmp/origin.git" && git init -q --bare "$tmp/private.git"
git clone -q "$up" "$tmp/work" && cd "$tmp/work" && git remote rename origin upstream && git remote add origin "$tmp/origin.git"
mkdir -p fork/scripts
install -m 755 "$here"/{sync,autofix,autofix-guards,prune-autofix,fold}.sh fork/scripts/ && cp "$here/fork.env" fork/scripts/
stub() { printf '#!/bin/bash\n%s\n' "$2" > "fork/scripts/$1" && chmod +x "fork/scripts/$1"; }
stub checks.sh '[ ! -f broken.txt ]'
stub build.sh 'mkdir -p "$2" && cd "$2" && echo "$1" > VERSION && touch "t3-$1-darwin-arm64.tar.gz" "t3-$1-linux-x64.tar.gz" "T3-Code-$1-arm64.zip"
[ ! -f "$STUB_TMP/during-build" ] || /bin/bash "$STUB_TMP/during-build"'
stub build-mobile.sh 'exit 0'
stub boot-check.sh 'exit 0'
stub latest-release.sh 'exit 0'
# The agent chat: does what $STUB_TMP/agent says in the worktree, or only settles old chats.
cat > fork/scripts/autofix-thread.mjs <<'EOF'
import { execFileSync } from "node:child_process";
if (process.argv[2] === "settle") process.exit(0);
const [, , , worktree, , prompt] = process.argv;
execFileSync("/bin/bash", [`${process.env.STUB_TMP}/agent`, worktree, prompt], { stdio: ["ignore", 2, 2] });
console.log(JSON.stringify({ environmentId: "e", threadId: "t", status: "completed" }));
EOF
git add -A && git commit -qm 'fork tooling'
commit fork.txt mine 'fork feature' && git push -q origin main
cd "$up" && commit other.txt two 'upstream two' && git tag v0.1.1-nightly.20260102.2 && git tag v0.1.1
commit other.txt three 'upstream three' && git tag v0.1.2-nightly.20260103.3
repo="$tmp/work"

# The first upload breaks once, as TLS on the build Mac does.
cat > "$bin/git" <<EOF
#!/bin/bash
if [ "\$1" = push ] && [ ! -f "$tmp/broke-once" ]; then touch "$tmp/broke-once"; echo "bad record mac" >&2; exit 1; fi
exec "$real_git" "\$@"
EOF
chmod +x "$bin/git"
sync
published || fail "a broken upload lost a finished update"
[ "$(fork_base)" = v0.1.1-nightly.20260102.2 ] || fail "the fork went to $(fork_base), not to the numbered release"

# The next release conflicts with the fork, and the agent stops in the middle of the rebase.
cd "$up" && commit fork.txt theirs 'upstream adds the same file' && git tag v0.1.2-nightly.20260104.4 && git tag v0.1.2
echo 'cd "$1" && git rebase -q v0.1.2-nightly.20260104.4; printf "UNRESOLVED\nfork.txt is left\n" > "$(dirname "$2")/report.md"' > "$tmp/agent"
tomorrow && sync
published && fail "an unresolved run was published"
run=$(ls -d "$HOME"/t3-fork/autofix/*)
[ -d "$run/worktree" ] || fail "the unfinished worktree is gone"

# The same day an agent ships a fork commit: it goes out on the old base and leaves the run alone.
cd "$tmp/work" && git fetch -q origin && git checkout -q -B main origin/main && commit extra.txt more 'fork fix' && git push -q origin main
sync
published || fail "a fork commit could not be shipped while an update is unfinished"
[ -d "$run/worktree" ] || fail "shipping a fork commit deleted the unfinished update"

# The next day's agent goes on in the same worktree and adds that commit at the end.
cat > "$tmp/agent" <<'EOF'
cd "$1" && cp "$2" "$STUB_TMP/prompt" && echo both > fork.txt && git add -A && git rebase --continue >&2 &&
  git cherry-pick "$(git -C "$STUB_TMP/work" rev-parse origin/main)" >&2 && printf 'RESOLVED\ndone\n' > "$(dirname "$2")/report.md"
EOF
tomorrow && sync
published || fail "the continued update was not published"
[ "$(fork_base)" = v0.1.2-nightly.20260104.4 ] || fail "the continued update left the fork on $(fork_base)"
[ "$(git -C "$tmp/origin.git" show main:fork.txt)/$(git -C "$tmp/origin.git" show main:extra.txt)" = both/more ] ||
  fail "the continued update lost a fork change"
grep -q 'fork fix' "$tmp/prompt" || fail "the agent was not told about the commit added since"
grep -q 'fork.txt is left' "$run/report-earlier.md" 2>/dev/null || [ ! -d "$run" ] || fail "the earlier report was lost"
[ -d "$run/worktree" ] && fail "the finished run was not cleaned up"

# A fork commit that fails the checks, with no newer release: that fix is continued the next day too.
git fetch -q origin && git checkout -q -B main origin/main && commit broken.txt oops 'fork breaks' && git push -q origin main
echo 'printf "UNRESOLVED\nhalf\n" > "$(dirname "$2")/report.md"' > "$tmp/agent"
tomorrow && sync
run=$(ls -d "$HOME"/t3-fork/autofix/* | tail -1)
echo 'cd "$1" && git rm -q broken.txt && git commit -q --amend --allow-empty --no-edit && printf "RESOLVED\ndone\n" > "$(dirname "$2")/report.md"' > "$tmp/agent"
tomorrow && sync
published || fail "the fix on the same release was not published"
case "$out" in *"$run/worktree"*) ;; *) fail "the fix on the same release started over" ;; esac

# A commit merged while the job builds costs neither that release nor the commit.
git clone -q "$tmp/origin.git" "$tmp/merger"
echo 'cd "$STUB_TMP/merger" && echo late > late.txt && git add -A && git commit -qm "merged meanwhile" && git push -q origin main' > "$tmp/during-build"
git fetch -q origin && git checkout -q -B main origin/main && commit extra.txt again 'another fork fix' && git push -q origin main
git -C "$tmp/merger" pull -q
sync
published || fail "a commit merged during the build threw the release away"
[ "$(git -C "$tmp/origin.git" show main:late.txt)" = late ] || fail "the release dropped a commit merged meanwhile"
find "$tmp/during-build" -delete

# Past 40 commits the fork's commits become one per area, with the same content.
git fetch -q origin && git checkout -q -B main origin/main
for n in $(seq 1 41); do commit many.txt "$n" "fork change $n"; done
git push -q origin main && content=$(git rev-parse 'HEAD^{tree}')
sync
published || fail "a fork with many commits was not published"
git fetch -q origin
[ "$(git rev-parse 'origin/main^{tree}')" = "$content" ] || fail "folding changed the fork's content"
[ "$(git rev-list --count "$(fork_base)..origin/main")" -le 5 ] || fail "41 commits were not folded"

[ "$status" = 0 ] && echo "sync: ok"
exit $status
