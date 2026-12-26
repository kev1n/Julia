#!/bin/bash
# The checks a synced fork must pass before it is built: no personal host or ID
# in what the fork adds, typecheck and lint of the workspace, the fork's own
# tests, and the upstream tests that sit beside the upstream files it changes.
#   fork/scripts/checks.sh <upstream-base-ref>
set -euo pipefail
base=${1:?upstream base ref}
cd "$(git rev-parse --show-toplevel)"
fork/scripts/check-literals.sh "$base"
export PATH="$HOME/.local/share/vite-plus/bin:$HOME/.local/share/vite-plus/fallback-bin:$PATH"
vp i # a new upstream base can change dependencies
# macOS ships bash 3.2 (no mapfile); file names here contain no newlines.
IFS=$'\n'
touched=($(git diff --name-only --diff-filter=AMR "$base"...HEAD -- '*.ts' '*.tsx'))
# Upstream dropped the per-package typecheck tasks; this is CI's typecheck and lint in one.
vp exec effect-tsgo vp check --no-fmt
tests=()
# bash 3.2 calls an empty array unset, so a change without TypeScript needs the longer form.
for file in ${touched[@]+"${touched[@]}"}; do
  case "$file" in
    *.test.ts | *.test.tsx) tests+=("$file") ;;
    *.tsx) [ -f "${file%.tsx}.test.tsx" ] && tests+=("${file%.tsx}.test.tsx") ;;
    *.ts) [ -f "${file%.ts}.test.ts" ] && tests+=("${file%.ts}.test.ts") ;;
  esac
done
if [ "${#tests[@]}" = 0 ]; then
  echo "No test file beside what changed."
  exit 0
fi
tests=($(printf '%s\n' "${tests[@]}" | sort -u))
# macOS's TMPDIR is a symlink (/var -> /private/var); upstream tests that compare
# temp paths fail on it even on a pristine upstream checkout, so use the real path.
results="$(git rev-parse --absolute-git-dir)/fork-checks-tests.json"
run_tests() {
  : > "$results"
  TMPDIR="$(cd "${TMPDIR:-/tmp}" && pwd -P)/" vp test run --reporter=default --reporter=json \
    --outputFile="$results" "$@"
}
run_tests "${tests[@]}" && exit 0
# A test browser that meets a new dependency restarts in the middle of a file, and a busy Mac runs
# into time limits. So the files that failed get one more run of their own before the update stops.
failed=($(node -e '
  const { testResults } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  for (const file of testResults) if (file.status === "failed") console.log(file.name);
' "$results"))
[ "${#failed[@]}" -gt 0 ] || exit 1
echo "== ${#failed[@]} test files failed. Once more:"
printf '%s\n' "${failed[@]}"
run_tests "${failed[@]}"
