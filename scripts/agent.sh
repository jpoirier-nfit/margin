#!/usr/bin/env bash
# Manages the LaunchAgent that runs auto-update.sh whenever the local `main` branch moves.
# usage: agent.sh install | uninstall | status | check-now
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
LABEL="com.jpoirier.margin.updater"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

case "${1:-}" in
  install)
    tool_dirs=""
    for t in node cargo task npm; do
      d="$(dirname "$(command -v "$t")")"
      [[ ":$tool_dirs:" == *":$d:"* ]] || tool_dirs="$tool_dirs:$d"
    done
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Application Support/Margin"
    cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$HERE/auto-update.sh</string></array>
  <key>WatchPaths</key><array>
    <string>$REPO/.git/refs/heads</string>
    <string>$REPO/.git/packed-refs</string>
  </array>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${tool_dirs#:}:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>MARGIN_REPO</key><string>$REPO</string>
  </dict>
</dict></plist>
PLIST
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "installed $LABEL (watching $REPO/.git/refs/heads)"
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "removed $LABEL"
    ;;
  status)
    launchctl print "$DOMAIN/$LABEL" 2>&1 | head -20 || true
    cat "$HOME/Library/Application Support/Margin/update-status.json" 2>/dev/null || echo "no update status yet"
    ;;
  check-now)
    # With the agent loaded, kickstart; otherwise run the update directly.
    if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
      launchctl kickstart "$DOMAIN/$LABEL"
    else
      exec "$HERE/auto-update.sh"
    fi
    ;;
  *) echo "usage: agent.sh install|uninstall|status|check-now" >&2; exit 2 ;;
esac
