#!/bin/bash
# boot-check.sh with two made-up servers: one that answers with its version, one that dies at start.
#   fork/scripts/boot-check.test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp=$(cd "$(mktemp -d)" && pwd -P)
status=0
fail() { echo "FAIL: $1"; printf '%s\n' "$out"; status=1; }
archive() { # <version> <what its t3 does>
  local name="t3-$1-darwin-arm64"
  mkdir -p "$tmp/$1/$name"
  printf '#!/bin/bash\n%s\n' "$2" > "$tmp/$1/$name/t3"
  chmod +x "$tmp/$1/$name/t3"
  tar -czf "$tmp/$1/$name.tar.gz" -C "$tmp/$1" "$name"
}
archive 1.0.0-a.1+b 'while [ "$1" != --port ]; do shift; done
exec /usr/bin/python3 - "$2" <<PY
import http.server, sys
class Answer(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{\\"serverVersion\\":\\"1.0.0-a.1+b\\"}")
http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), Answer).serve_forever()
PY'
archive 2.0.0 'echo "Cannot find module x" >&2; exit 1'

out=$("$here/boot-check.sh" "$tmp/1.0.0-a.1+b/t3-1.0.0-a.1+b-darwin-arm64.tar.gz" 2>&1) || fail "a server that answers did not pass"
out=$("$here/boot-check.sh" "$tmp/2.0.0/t3-2.0.0-darwin-arm64.tar.gz" 2>&1) && fail "a server that dies at start passed"
case "$out" in *"Cannot find module x"*) ;; *) fail "the reason is not in the output" ;; esac
[ "$status" = 0 ] && echo "boot-check: ok"
exit $status
