#!/bin/bash
# watchdog.sh restarts a server that stops answering after it has answered, and leaves a
# process that has not answered since it started (the first start after an upgrade) alone.
#   fork/scripts/watchdog.test.sh
# Runs the real script against a scratch HOME; launchctl, lsof, ps, curl and sample are stubbed
# as exported functions, and launchctl records its calls.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
launchctl() { [ "$1" = print ] || echo "launchctl $*" >> "$STUB_TMP/calls"; }
lsof() { echo "$STUB_PID"; }
ps() { case "$*" in *lstart*) echo "${STUB_START:-Mon Dec 14 09:00:00 2026}" ;; *) echo 1024 ;; esac; }
curl() { echo "$STUB_HTTP"; }
sample() { :; }
export -f launchctl lsof ps curl sample
export STUB_TMP="$tmp"
status=0
fail() { echo "FAIL: $1"; tail -n 5 "$tmp/t3-fork/logs/watchdog.log"; status=1; }
# One launchd run: the listener's pid and what /api/health answers. The watchdog's own
# restart grace is cleared, so consecutive runs stand for consecutive minutes.
check() {
  rm -f "$tmp/t3-fork/watchdog.failures.restarted"
  STUB_PID=$1 STUB_HTTP=$2 HOME="$tmp" /bin/bash "$here/watchdog.sh"
}
restarts() { grep -c kickstart "$tmp/calls" 2>/dev/null || echo 0; }

# A long-running process that answered, then stops answering: restarted on the third failure.
check 100 200
check 100 000
check 100 000
[ "$(restarts)" = 0 ] || fail "restarted before the third failed check"
check 100 000
[ "$(restarts)" = 1 ] || fail "a hung process that had answered was not restarted"

# The process started in its place has not answered yet: its failures do not count.
for _ in 1 2 3 4 5; do check 200 000; done
[ "$(restarts)" = 1 ] || fail "restarted a process that has not answered since it started"
check "" 000
[ "$(restarts)" = 1 ] || fail "counted a check with nothing listening"

# Once it has answered, it is watched like any other.
check 200 200
for _ in 1 2 3; do check 200 000; done
[ "$(restarts)" = 2 ] || fail "a process that answered once was never restarted"

# After a reboot a new process can get the pid of one that answered: it has not answered yet.
STUB_START="Mon Dec 14 09:00:00 2026" check 300 200
for _ in 1 2 3; do STUB_START="Tue Dec 15 09:00:00 2026" check 300 000; done
[ "$(restarts)" = 2 ] || fail "a new process that reused an answered pid inherited its failures"

[ "$status" = 0 ] && echo ok
exit "$status"
