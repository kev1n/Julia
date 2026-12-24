#!/bin/bash
# Starts a built server once, in a home of its own beside the archive, and waits until it answers
# with its version. A release whose server dies at start passes types, tests and the build: on
# 2026-11-17 one was installed and every machine had to switch back.
#   fork/scripts/boot-check.sh <t3-<version>-<platform>.tar.gz>
set -euo pipefail
archive=${1:?archive}
name=$(basename "$archive" .tar.gz)
version=$(sed -E 's/^t3-(.*)-(darwin-arm64|linux-x64)$/\1/' <<< "$name")
# In the build's output folder, which sync.sh removes two releases later.
scratch="$(cd "$(dirname "$archive")" && pwd -P)/boot-check"
mkdir -p "$scratch/home"
tar -xzf "$archive" -C "$scratch"
port=$(/usr/bin/python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
env -u T3CODE_HOME -u T3_SERVICE_LAUNCHER_CONTEXT -u T3_BOOT_SERVICE_UNIT \
  "$scratch/$name/t3" serve --base-dir "$scratch/home" --port "$port" --host 127.0.0.1 --no-browser "$scratch/home" \
  > "$scratch/server.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for _ in $(seq 1 120); do
  answer=$(curl -s --max-time 5 "http://127.0.0.1:$port/.well-known/t3/environment" |
    /usr/bin/python3 -c 'import json, sys; print(json.load(sys.stdin).get("serverVersion", ""))' 2>/dev/null || true)
  [ "$answer" = "$version" ] && { echo "boot-check: $version starts and answers."; exit 0; }
  kill -0 "$server" 2>/dev/null || break
  sleep 1
done
echo "boot-check: the built server did not come up as $version (it answered \"$answer\"). Its last lines:"
tail -30 "$scratch/server.log"
exit 1
