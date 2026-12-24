#!/bin/bash
# Folds the fork's commits on top of an upstream tag into one commit per area, content unchanged.
# Each file is in exactly one of them, so an update can stop on a file only once. sync.sh runs it
# once the fork has more than 40 commits; the release tags keep the commits it replaces.
#   fork/scripts/fold.sh <upstream-ref>
set -euo pipefail
upstream=$(git rev-parse "${1:?upstream ref}^{commit}")
cd "$(git rev-parse --show-toplevel)"
git diff --quiet HEAD || { echo "fold.sh: the checkout has uncommitted changes."; exit 1; }
content=$(git rev-parse "HEAD^{tree}")
folded=$(git rev-list --count "$upstream..HEAD")
export GIT_INDEX_FILE="$(git rev-parse --absolute-git-dir)/fold-index"
git read-tree "$upstream"
parent=$upstream
area() { # <subject> <pathspec>...: the fork's content of these paths that no earlier area took
  local subject=$1 have tree
  shift
  have=$(git write-tree)
  # "<mode> <object><tab><path>" for update-index; a deleted file has mode 000000.
  git -c core.quotePath=false diff-tree -r --no-renames "$have" "$content" -- "$@" |
    sed -E 's/^:[0-9]+ ([0-9]+) [0-9a-f]+ ([0-9a-f]+) [A-Z]/\1 \2/' |
    git update-index --index-info
  tree=$(git write-tree)
  [ "$tree" = "$have" ] && return
  parent=$(git commit-tree "$tree" -p "$parent" -m "$subject" \
    -m "FORK.md says what each change is for. The release tags keep the single commits." \
    -m "Co-Authored-By: Claude Code <noreply@anthropic.com>")
}
area "fork: scripts and notes" fork FORK.md
area "fork: server" apps/server
area "fork: web and desktop" apps/web apps/desktop
area "fork: phone" apps/mobile apps/mobile-nitro
area "fork: shared packages, docs and tooling" .
[ "$(git rev-parse "$parent^{tree}")" = "$content" ] || { echo "fold.sh: the content changed; nothing was folded."; exit 1; }
unset GIT_INDEX_FILE
git reset -q --soft "$parent"
echo "Folded $folded commits into $(git rev-list --count "$upstream..HEAD")."
