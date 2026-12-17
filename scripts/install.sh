#!/usr/bin/env bash
# Replaces ~/Applications/Margin.app with a built bundle and relaunches it if it was running.
# usage: install.sh <path-to-Margin.app> <rev>
set -euo pipefail

SRC="${1:?usage: install.sh <path-to-Margin.app> <rev>}"
REV="${2:-unknown}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/status.sh
source "$HERE/status.sh"

DEST="$HOME/Applications/Margin.app"
PREV="$STATE_DIR/previous/Margin.app"
BIN="$DEST/Contents/MacOS/"

[[ -d "$SRC/Contents" ]] || { echo "not an app bundle: $SRC" >&2; exit 1; }
mkdir -p "$HOME/Applications" "$(dirname "$PREV")"

was_running=0
pgrep -f "$BIN" >/dev/null 2>&1 && was_running=1
first_install=0
[[ -d "$DEST" ]] || first_install=1

if ((was_running)); then
  write_status restarting "$REV" "Updated to ${REV:0:7}, restarting"
  sleep 3 # time for the app to show its banner
  osascript -e 'tell application "Margin" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do pgrep -f "$BIN" >/dev/null 2>&1 || break; sleep 0.5; done
  pkill -f "$BIN" 2>/dev/null || true
fi

rm -rf "$PREV"
((first_install)) || mv "$DEST" "$PREV"
if ! ditto "$SRC" "$DEST" || ! codesign --force --deep --sign - "$DEST" >/dev/null 2>&1; then
  rm -rf "$DEST"
  [[ -d "$PREV" ]] && mv "$PREV" "$DEST"
  write_status failed "$REV" "install failed; previous version restored"
  exit 1
fi

echo "$REV" >"$STATE_DIR/installed-rev"
write_status ok "$REV" "Updated to ${REV:0:7}"
if [[ -z "${MARGIN_NO_OPEN:-}" ]] && ((was_running || first_install)); then open "$DEST"; fi
