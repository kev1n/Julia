#!/bin/bash
# fold.sh in a scratch repository: the content stays, each file is in one commit, areas without a
# change get none, and uncommitted work stops it.
#   fork/scripts/fold.test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp=$(cd "$(mktemp -d)" && pwd -P)
export HOME="$tmp" GIT_CONFIG_NOSYSTEM=1
git config --global user.name t && git config --global user.email t@example.com
git init -q -b main "$tmp/repo" && cd "$tmp/repo"
status=0
fail() { echo "FAIL: $1"; git log --stat --format='%h %s' up..HEAD; status=1; }
commit() { git add -A && git commit -qm "$1"; }

mkdir -p apps/server apps/web fork/scripts packages
echo a > apps/server/a.ts && echo b > apps/server/gone.ts && echo c > apps/web/c.ts && echo d > packages/d.ts
commit upstream && git tag up
echo a2 > apps/server/a.ts && commit "one: server"
echo c2 > "apps/web/name with space.ts" && echo a3 > apps/server/a.ts && commit "two: server and web"
git rm -q apps/server/gone.ts && echo n > FORK.md && echo d2 > packages/d.ts && commit "three: a deletion, notes, a package"
printf '#!/bin/bash\n' > fork/scripts/x.sh && chmod +x fork/scripts/x.sh && commit "four: a script"
content=$(git rev-parse 'HEAD^{tree}')

echo dirty > apps/server/a.ts
"$here/fold.sh" up > /dev/null && fail "it folded over uncommitted work"
git checkout -q -- apps/server/a.ts

"$here/fold.sh" up || fail "it stopped"
[ "$(git rev-parse 'HEAD^{tree}')" = "$content" ] || fail "the content changed"
[ -z "$(git status --porcelain)" ] || fail "the checkout differs from the new commits"
[ "$(git log --reverse --format=%s up..HEAD)" = "fork: scripts and notes
fork: server
fork: web and desktop
fork: shared packages, docs and tooling" ] || fail "other commits than the areas with changes"
[ -z "$(git log --format= --name-only up..HEAD | sort | uniq -d)" ] || fail "a file is in two commits"
[ "$status" = 0 ] && echo "fold: ok"
exit $status
