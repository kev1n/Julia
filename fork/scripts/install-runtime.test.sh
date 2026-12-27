#!/bin/bash
# On Linux install-runtime.sh switches versions with the new runtime's own
# `t3 service install` (the systemd unit starts the runtime it was installed from),
# which also installs the service on a machine that has none yet. A server that needs long for
# its first start is waited for, one that dies is switched back, and never across a migration.
#   fork/scripts/install-runtime.test.sh
# Runs the real script against a scratch HOME with uname, curl and the runtime stubbed.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/archive/t3-1.0.0+fork.abc-linux-x64"
printf '#!/bin/bash\necho Linux\n' > "$tmp/bin/uname"
# The server reports the version the state file names.
printf '#!/bin/bash\n/usr/bin/python3 -c %s "%s"\n' \
  "'import json,sys; print(json.dumps({\"serverVersion\": json.load(open(sys.argv[1]))[\"activeVersion\"]}))'" \
  "$tmp/.t3/runtime/service-state.json" > "$tmp/bin/curl"
# The runtime: --version, and `service install`, which records its arguments and writes the state.
cat > "$tmp/archive/t3-1.0.0+fork.abc-linux-x64/t3" <<STUB
#!/bin/bash
[ "\$1" = --version ] && { echo "t3 v1.0.0+fork.abc"; exit 0; }
echo "\$*" >> "$tmp/service-install"
echo '{"protocol": 1, "activeVersion": "1.0.0+fork.abc"}' > "$tmp/.t3/runtime/service-state.json"
STUB
chmod +x "$tmp/bin/uname" "$tmp/bin/curl" "$tmp/archive/t3-1.0.0+fork.abc-linux-x64/t3"
archive="$tmp/t3-1.0.0+fork.abc-linux-x64.tar.gz"
tar -czf "$archive" -C "$tmp/archive" t3-1.0.0+fork.abc-linux-x64
status=0
# Without T3CODE_HOME, which a T3 chat's shell inherits and which would aim at the real ~/.t3.
out=$(env -u T3CODE_HOME HOME="$tmp" PATH="$tmp/bin:$PATH" /bin/bash "$here/install-runtime.sh" "$archive" 2>&1) ||
  { echo "FAIL: the first install on Linux failed"; status=1; }
grep -qx "service install --base-dir $tmp/.t3 --allow-downgrade" "$tmp/service-install" 2>/dev/null ||
  { echo "FAIL: the switch was not the runtime's own service install"; status=1; }
[ -x "$tmp/.t3/runtime/versions/1.0.0+fork.abc/t3" ] ||
  { echo "FAIL: the runtime was not unpacked under its version"; status=1; }

# An update from 1.0.0 to 2.0.0 that does not answer at once. `ps` shows its server: the same
# process while it is at work, a new one each time when it dies. Nothing really sleeps.
# Its archive has the folder name without a version that upstream gives Linux archives.
mkdir -p "$tmp/archive/t3-linux-x64" "$tmp/.t3/userdata"
sed 's/1\.0\.0/2.0.0/g' "$tmp/archive/t3-1.0.0+fork.abc-linux-x64/t3" > "$tmp/archive/t3-linux-x64/t3"
chmod +x "$tmp/archive/t3-linux-x64/t3"
second="$tmp/t3-2.0.0+fork.abc-linux-x64.tar.gz"
tar -czf "$second" -C "$tmp/archive" t3-linux-x64
printf '#!/bin/bash\nexit 0\n' > "$tmp/bin/sleep"
cat > "$tmp/bin/ps" <<STUB
#!/bin/bash
[ "\$(cat "$tmp/server")" = dies ] && pid=\$RANDOM || pid=42
echo "\$pid $tmp/.t3/runtime/versions/2.0.0+fork.abc/t3 serve"
STUB
# Answers as 1.0.0 always, and as 2.0.0 only after \$answers_after polls.
cat > "$tmp/bin/curl" <<STUB
#!/bin/bash
active=\$(/usr/bin/python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["activeVersion"])' "$tmp/.t3/runtime/service-state.json")
if [ "\$active" = "2.0.0+fork.abc" ]; then
  echo x >> "$tmp/polls"
  [ "\$(wc -l < "$tmp/polls")" -gt "\$(cat "$tmp/answers-after")" ] || exit 7
fi
echo "{\"serverVersion\": \"\$active\"}"
STUB
chmod +x "$tmp/bin/sleep" "$tmp/bin/ps" "$tmp/bin/curl"
database() { # <migration>
  /usr/bin/python3 -c 'import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("CREATE TABLE IF NOT EXISTS effect_sql_migrations (migration_id)")
db.execute("INSERT INTO effect_sql_migrations VALUES (?)", (int(sys.argv[2]),))
db.commit()' "$tmp/.t3/userdata/statev2.sqlite" "$1"
}
update() { # <works|dies> <polls before it answers>
  echo "$1" > "$tmp/server"
  echo "$2" > "$tmp/answers-after"
  : > "$tmp/polls"
  "$tmp/.t3/runtime/versions/1.0.0+fork.abc/t3" service install > /dev/null
  out=$(env -u T3CODE_HOME HOME="$tmp" PATH="$tmp/bin:$PATH" /bin/bash "$here/install-runtime.sh" "$second" 2>&1)
}
active() { /usr/bin/python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["activeVersion"])' "$tmp/.t3/runtime/service-state.json"; }
database 139
update works 100 || { echo "FAIL: a first start longer than two minutes was not waited for"; status=1; }
[ "$(active)" = 2.0.0+fork.abc ] || { echo "FAIL: the slow update was switched back"; status=1; }
update dies 9999 && { echo "FAIL: a server that dies passed"; status=1; }
[ "$(active)" = 1.0.0+fork.abc ] || { echo "FAIL: a server that dies was not switched back"; status=1; }
# The dying server gets as far as upgrading the database.
sed -i.bak 's|^echo "\$pid|[ -f "'"$tmp"'/upgraded" ] \|\| { touch "'"$tmp"'/upgraded"; /usr/bin/python3 -c "import sqlite3; d = sqlite3.connect(\\"'"$tmp"'/.t3/userdata/statev2.sqlite\\"); d.execute(\\"INSERT INTO effect_sql_migrations VALUES (150)\\"); d.commit()"; }\n&|' "$tmp/bin/ps"
update dies 9999 && { echo "FAIL: a server that dies after the upgrade passed"; status=1; }
[ "$(active)" = 2.0.0+fork.abc ] || { echo "FAIL: an upgraded database was handed back to the old build"; status=1; }

[ "$status" = 0 ] && echo ok || printf 'output:\n%s\n' "$out"
exit "$status"
