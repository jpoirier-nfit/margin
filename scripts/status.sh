# shellcheck shell=bash
# Sourced by the updater scripts. Writes the status file the app polls.
STATE_DIR="$HOME/Library/Application Support/Margin"
mkdir -p "$STATE_DIR"

# write_status <state> <rev> <message>
write_status() {
  jq -n --arg state "$1" --arg rev "${2:-}" --arg message "${3:-}" \
    '{state: $state, rev: $rev, message: $message, time: now}' \
    >"$STATE_DIR/update-status.json.tmp"
  mv "$STATE_DIR/update-status.json.tmp" "$STATE_DIR/update-status.json"
}
