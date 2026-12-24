#!/bin/bash
# When the daily sync cannot rebase, check or build the fork, hand the problem to
# an agent chat on this Mac's T3 Code server (it shows in the app) and judge
# what it leaves behind. Called by sync.sh; it never pushes or publishes.
#   fork/scripts/autofix.sh <upstream-ref> <fork-head> <problem> <sync-log> <dir> <limit-seconds>
# The agent works in the git worktree <dir>/worktree on branch autofix/<stamp>,
# started at <fork-head>, and writes <dir>/report.md. When <dir>/worktree exists,
# an earlier run stopped there and this one continues its work; sync.sh passes only
# a <dir> whose <dir>/fork-head is an ancestor of <fork-head>. Exit 0 and <dir>/result
# (the fixed commit) only when its branch is a finished rebase onto
# <upstream-ref> that keeps the fork's (non-merge) commit series and does not switch off checks
# or tests; sync.sh then reruns the same checks and build on it before publishing.
# <dir>/thread.json (environment and thread ids) and <dir>/verdict explain the outcome.
set -uo pipefail
latest=${1:?upstream ref}
before=${2:?fork head}
problem=${3:?problem}
sync_log=${4:?sync log}
dir=${5:?work dir}
limit=${6:?time limit in seconds}
repo=$(git rev-parse --show-toplevel)
here="$repo/fork/scripts"
. "$here/fork.env" || exit 1 # fork_repo, fork_branch, version_label
worktree="$dir/worktree"
branch="autofix/$(basename "$dir")"
report="$dir/report.md"
base=$(git describe --tags --abbrev=0 --match 'v*-nightly.*' "$before")
mkdir -p "$dir"
verdict() { echo "$1" > "$dir/verdict"; echo "autofix: $1"; exit 1; }

# The series a rebase replays: merge commits from GitHub's "Merge pull request" button drop out.
series() { git log --no-merges --topo-order --reverse --format='%h %s' "$1..$before"; }
commits=$(series "$base")
if [ -d "$worktree" ]; then
  start="You are in a git worktree on branch \`$branch\`. An earlier run worked on this same job here and stopped before it was done ($(cat "$dir/verdict" 2>/dev/null || echo "it ended without a verdict")). Continue its work, do not start over: \`git status\` says whether its rebase is still in progress, \`git log\` what is already replayed, and \`$dir/report-earlier.md\`, if it is there, what it found."
  first="Finish that rebase. If it went onto an older release than \`$latest\`, then \`git rebase --onto $latest <the older one>\`."
  added=$(series "$(cat "$dir/fork-head")")
  [ -z "$added" ] || first="$first The fork has gained these commits since; put them on top at the end, in this order, with \`git cherry-pick\`:

\`\`\`
$added
\`\`\`
"
  [ -f "$report" ] && mv "$report" "$dir/report-earlier.md"
  rm -f "$dir/result" "$dir/verdict" "$dir/thread.json"
else
  git worktree add -q -B "$branch" "$worktree" "$before" || verdict "could not create the worktree $worktree"
  start="You are in a git worktree on branch \`$branch\`, at the fork head \`$before\` (origin/$fork_branch)."
  first="\`git rebase $latest\` (skip if the branch is already on \`$latest\`)."
fi
# What the next run needs to continue this one (unfinished_run in sync.sh).
echo "$latest" > "$dir/upstream"
echo "$before" > "$dir/fork-head"
# Build with a version shaped like the sync's own (build.sh needs semver).
case "$latest" in
  v*-nightly.*) upstream_version=${latest#v} ;;
  *) upstream_version=$(git show "$latest:apps/server/package.json" | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])') ;;
esac
version="$upstream_version+$version_label.autofix"
# The chat's shell inherits the T3 Code service's variables, which the sync's
# own (launchd) environment lacks; upstream tests read them (and T3CODE_HOME
# points at the live install), so the agent runs the commands without them.
clean_env="env -u T3CODE_HOME -u T3_SERVICE_LAUNCHER_CONTEXT -u T3_BOOT_SERVICE_UNIT"
cat > "$dir/prompt.md" <<PROMPT
The daily sync of the Julia fork of T3 Code ($fork_repo, branch \`$fork_branch\`) failed on this build Mac and nobody is watching: work unattended, never ask a question, and finish in this one turn.

## What failed

$problem

Sync log: $sync_log

## Your job

$start The fork is upstream \`$base\` plus these commits: the first ones hold everything of one area of the code, each later one is a single change:

\`\`\`
$commits
\`\`\`

1. $first Resolve each conflict inside the commit being replayed, then \`git rebase --continue\`. Read FORK.md and the commit's own intent first: keep upstream's new behaviour and re-apply the fork's change on top of it.
2. Run exactly these, in order, and fix what fails (the \`env -u\` prefix gives them the sync's environment instead of the T3 Code service's):
   \`$clean_env fork/scripts/checks.sh $latest\`
   \`$clean_env fork/scripts/build.sh "$version" "$dir/build"\`
   \`fork/scripts/boot-check.sh "$dir/build/t3-$version-darwin-arm64.tar.gz"\`
   \`$clean_env fork/scripts/build-mobile.sh build "$version" "$dir/build" "\$HOME/t3-fork/out/mobile"\`
   Fix a failure inside the fork commit it belongs to (\`git commit --fixup=<sha>\`, then \`GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash $latest\`), never as a new commit on top, and rerun all four until every one passes.
3. Leave the branch at the result with no rebase in progress.

## Rules (the sync checks these mechanically and rejects your branch otherwise)

- The commit list after \`$latest\` must have exactly the subjects above, in the same order. No "fix conflicts" commit.
- Do not touch anything under \`fork/\` (the checks and build scripts), and do not delete, skip, \`.only\` or weaken tests, or add \`@ts-ignore\`, \`@ts-expect-error\`, \`@ts-nocheck\`, or lint-disable comments (except the reason comment upstream requires on a React effect: \`// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>\`). If the only way to green is one of these, stop and say so. One exception: a new upstream test of code that a fork commit deletes goes with that code. The release notes list every test that went away, so give the reason for each in the report.
- Do not push, publish, open issues, or touch \`~/src/t3code-fork\`, the \`$fork_branch\` branch, \`~/t3-fork/out\`, or \`~/.t3/userdata\`. The sync reruns the same checks and build itself and publishes only if they pass.

## When you finish

Write \`$report\` (outside the repo). First line exactly \`RESOLVED\` or \`UNRESOLVED\`. Then, in plain words for the fork's owner: what conflicted or failed (file and fork commit), how you resolved it, and the result of each of the four commands. If unresolved: why, and what is left to do, because tomorrow's run continues in this worktree from your report. When time runs short, commit or finish the step you are on and write the report first.
PROMPT

# Keep only this run's chat in the thread list; older ones stay under Settled.
node "$here/autofix-thread.mjs" settle || echo "autofix: could not settle older auto-fix chats"
echo "autofix: launching an agent chat on $(hostname -s) in $worktree"
node "$here/autofix-thread.mjs" "$repo" "$worktree" "Fork sync auto-fix: $latest" "$dir/prompt.md" "$limit" > "$dir/thread.json" ||
  verdict "could not run the chat on the T3 Code server"
cat "$dir/thread.json"
status=$(/usr/bin/python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["status"])' "$dir/thread.json")

if [ "$status" = "timed out" ]; then
  [ "$limit" = 3600 ] && took="1 hour" || took="$limit seconds"
  verdict "timed out after $took; the chat's turn was stopped (UNRESOLVED)"
fi
[ -f "$report" ] || verdict "the agent stopped ($status) without writing $report"
[ "$(head -1 "$report")" = "RESOLVED" ] || verdict "the agent could not resolve it (its report says $(head -1 "$report"))"
# REBASE_HEAD can outlive a finished rebase; only the state directories mean one is in progress.
for state_dir in rebase-merge rebase-apply; do
  [ -d "$(git -C "$worktree" rev-parse --path-format=absolute --git-path "$state_dir")" ] &&
    verdict "the agent left a rebase in progress"
done
result=$(git rev-parse "$branch")
git merge-base --is-ancestor "$latest" "$result" || verdict "the agent's branch is not on $latest"
git diff --quiet "$before" "$result" -- fork || verdict "the agent changed files under fork/ (the checks and build scripts)"
guards=$("$here/autofix-guards.sh" "$base" "$before" "$latest" "$result") || verdict "$guards"

echo "$result" > "$dir/result"
printf "agent's branch %s passed the guards\n%s\n" "$result" "$guards" > "$dir/verdict"
echo "autofix: $(cat "$dir/verdict")"
