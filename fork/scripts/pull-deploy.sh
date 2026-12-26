#!/bin/bash
# Daily on every Mac (LaunchAgent <job_label_prefix>.deploy) and Linux machine (systemd
# user timer of the same name): install the newest release of the fork's repository if this
# machine does not run it yet. Server runtime everywhere; the desktop app too where Julia or
# the legacy fork app is installed.
# Waits for a later run while any thread is working or has background work
# live (live-work.sh); when there is none it hands the install to a
# deploy-when-idle.sh job, which drains the server first, so a deploy never
# cuts either off. Where the desktop app is installed it also raises a
# notification while a "Fork sync failed" issue is open.
set -uo pipefail
# fork_repo, and artifacts_url: the build outputs the build Mac serves (fork_latest_release).
. "$(dirname "$0")/fork.env" || exit 1
state="$HOME/t3-fork"
mkdir -p "$state/logs" "$state/releases"
exec >> "$state/logs/deploy.log" 2>&1
export GODEBUG=netdns=go # gh misreads DNS failures as a bad token without it
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
echo "== deploy check $(date)"
fork_require fork_repo artifacts_url || exit 1

if fork_desktop_installed; then
  failed=$(gh issue list -R "$fork_repo" --state open --search "\"Fork sync failed\" in:title" --json url -q '.[0].url' 2>/dev/null)
  [ -n "$failed" ] && /usr/bin/osascript -e "display notification \"Nothing was deployed. Details: $failed\" with title \"T3 Code fork sync failed\""
fi

tag=$(fork_latest_release) || exit 1
[ -n "$tag" ] || { echo "no release"; exit 0; }
# Keeps the downloads of the newest release and the one before it.
prune_downloads() {
  ls -1dt "$state/releases"/*/ 2>/dev/null | tail -n +3 | xargs rm -rf
}
# A job that waits for an idle moment moves on to each newer release and downloads it itself.
if fork_install_waits; then
  echo "an install already waits for an idle moment; $tag is left to it"
  prune_downloads
  exit 0
fi
dir="$state/releases/$tag"
if [ ! -f "$dir/VERSION" ]; then
  rm -rf "$dir.partial"
  fork_download_release "$tag" "$dir.partial" || exit 1
  v=$(cat "$dir.partial/VERSION")
  fork_release_files "$dir.partial/SHA256SUMS" > "$dir.partial/SHA256SUMS.here" || exit 1
  for file in $(awk '{print $2}' "$dir.partial/SHA256SUMS.here"); do
    fork_fetch --output "$dir.partial/$file" "$artifacts_url/$v/$file" || exit 1
  done
  (cd "$dir.partial" && fork_sha256_check SHA256SUMS.here) || exit 1
  mv "$dir.partial" "$dir"
fi
version=$(cat "$dir/VERSION")
# Install with the scripts that shipped in the release, so they stay in step with it.
scripts="$dir/scripts"
[ -d "$scripts" ] || { mkdir -p "$scripts" && tar -xzf "$dir/fork-scripts.tar.gz" -C "$scripts"; }
active=$(/usr/bin/python3 -c 'import json,os; print(json.load(open(os.path.expanduser("~/.t3/runtime/service-state.json")))["activeVersion"])')

if [ "$active" != "$version" ]; then
  # Runs, and background subagents, shells and Monitors left running after a turn ended.
  if ! work=$("$scripts/live-work.sh"); then
    echo "Could not read live work; leaving $active in place until the next run."
  elif [ -n "$work" ]; then
    echo "$(printf '%s\n' "$work" | wc -l | tr -d ' ') live item(s); leaving $active in place until the next run:"
    printf '%s\n' "$work" | sort | uniq -c | sed 's/^/    /'
  else
    # Idle now: the deploy-when-idle job drains the server first, so work that
    # starts before the restart is refused instead of cut off.
    "$scripts/deploy-when-idle.sh" --schedule "$tag"
  fi
fi

if fork_desktop_installed && [ "$(cat "$state/desktop-version" 2>/dev/null)" != "$version" ]; then
  "$scripts/install-desktop.sh" "$(ls "$dir"/T3-Code-*-arm64.zip)" && echo "$version" > "$state/desktop-version"
fi
prune_downloads
