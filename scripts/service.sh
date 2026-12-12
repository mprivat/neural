#!/bin/bash
# Run Neural as a macOS service that starts at login and restarts if it stops.
#
#   scripts/service.sh install     build if needed, then install and start the service
#   scripts/service.sh uninstall   stop the service and remove it
#   scripts/service.sh restart     restart it (after a new build)
#   scripts/service.sh status      show whether it is running
#   scripts/service.sh logs        follow its log
#
# Settings, read at install time:
#   NEURAL_HOST  interface to bind (default 0.0.0.0, reachable from the local network)
#   NEURAL_PORT  port (default 4747)
#
# This is a per-user LaunchAgent, so it starts when this user logs in. On a
# server, turn on automatic login for the user so that happens at boot. A
# system-wide daemon is not used because iCloud Drive, where the vault lives,
# is only available inside the user's login session.
set -euo pipefail

LABEL="com.mprivat.neural"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/neural"
LOG="$LOG_DIR/neural.log"
DOMAIN="gui/$(id -u)"
HOST="${NEURAL_HOST:-0.0.0.0}"
PORT="${NEURAL_PORT:-4747}"

[[ "$(uname)" == "Darwin" ]] || { echo "This script manages a macOS LaunchAgent and only runs on macOS." >&2; exit 1; }

# Unloading is asynchronous, and loading again before it finishes fails, so wait for it.
stop() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  for _ in $(seq 1 50); do
    launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || return 0
    sleep 0.2
  done
  echo "Timed out waiting for $LABEL to stop." >&2
  return 1
}

case "${1:-}" in
  install)
    NODE="$(command -v node || true)"
    [[ -n "$NODE" ]] || { echo "node was not found on PATH." >&2; exit 1; }
    cd "$REPO"
    [[ -d node_modules ]] || npm ci
    [[ -f apps/galaxy/dist/index.html ]] || npm run build
    mkdir -p "$LOG_DIR" "$(dirname "$PLIST")"
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$REPO/apps/galaxy/server.ts</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOST</key>
    <string>$HOST</string>
    <key>PORT</key>
    <string>$PORT</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$LOG</string>
  <key>StandardErrorPath</key>
  <string>$LOG</string>
</dict>
</plist>
PLIST
    stop
    launchctl bootstrap "$DOMAIN" "$PLIST"
    launchctl enable "$DOMAIN/$LABEL"
    echo "Installed $LABEL. Serving on port $PORT (bound to $HOST). Log: $LOG"
    ;;
  uninstall)
    stop
    rm -f "$PLIST"
    echo "Removed $LABEL. The log folder $LOG_DIR was left in place."
    ;;
  restart)
    launchctl kickstart -k "$DOMAIN/$LABEL"
    echo "Restarted $LABEL."
    ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "^[[:space:]](state|pid|last exit code) ="; then
      :
    else
      echo "$LABEL is not installed."
      exit 1
    fi
    ;;
  logs)
    tail -n 50 -f "$LOG"
    ;;
  *)
    sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
