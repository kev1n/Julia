#!/bin/bash
# checks.sh with vp and the name check stubbed: test files that fail once get a second run of
# their own, files that fail twice stop the update, and so does a run without a result.
#   fork/scripts/checks.test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp=$(cd "$(mktemp -d)" && pwd -P)
node_bin=$(node -p process.execPath) # a version manager's shim needs the real HOME
export HOME="$tmp/home" STUB_TMP="$tmp" GIT_CONFIG_NOSYSTEM=1
bin="$HOME/.local/share/vite-plus/bin" # checks.sh puts it first on PATH
mkdir -p "$bin" && ln -s "$node_bin" "$bin/node"
# Each test run fails while $STUB_TMP/failures counts down; "crash" leaves no result.
cat > "$bin/vp" <<'EOF'
#!/bin/bash
[ "$1 ${2:-}" = "test run" ] || exit 0
echo "$*" >> "$STUB_TMP/runs"
left=$(cat "$STUB_TMP/failures")
[ "$left" = crash ] && exit 1
for arg in "$@"; do case "$arg" in --outputFile=*) out=${arg#*=} ;; esac; done
[ "$left" = 0 ] && { echo '{"testResults":[]}' > "$out"; exit 0; }
echo $((left - 1)) > "$STUB_TMP/failures"
printf '{"testResults":[{"name":"%s/b.test.ts","status":"failed"},{"name":"a","status":"passed"}]}' "$PWD" > "$out"
exit 1
EOF
chmod +x "$bin/vp"
repo="$tmp/repo"
git init -q -b main "$repo" && cd "$repo" && git config user.name t && git config user.email t@example.com
mkdir -p fork/scripts && install -m 755 "$here/checks.sh" fork/scripts/
printf '#!/bin/bash\n' > fork/scripts/check-literals.sh && chmod +x fork/scripts/check-literals.sh
git add -A && git commit -qm base && git tag base
touch a.test.ts b.test.ts && git add -A && git commit -qm change

status=0
check() { # <failures> <expected exit> <expected runs> <what>
  echo "$1" > "$tmp/failures"
  : > "$tmp/runs"
  out=$(/bin/bash fork/scripts/checks.sh base 2>&1)
  code=$?
  runs=$(wc -l < "$tmp/runs" | tr -d ' ')
  [ "$code" = "$2" ] && [ "$runs" = "$3" ] && return
  echo "FAIL: $4 (exit $code, $runs runs)"
  printf '%s\n' "$out"
  status=1
}
check 0 0 1 "a run without failures needs no second one"
check 1 0 2 "a file that fails once passes the check"
tail -1 "$tmp/runs" | grep -q ' a.test.ts' && { echo "FAIL: the second run repeats files that passed"; status=1; }
check 2 1 2 "a file that fails twice stops the update"
check crash 1 1 "a run without a result stops the update"
[ "$status" = 0 ] && echo "ok"
exit $status
