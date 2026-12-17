#!/usr/bin/env bash
# Restores the previously installed build. The updater keeps exactly one.
# The installed revision is recorded as the current main, so the updater waits for the next commit.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/status.sh"
PREV="$STATE_DIR/previous/Margin.app"
[[ -d "$PREV" ]] || { echo "no previous build to restore" >&2; exit 1; }
exec "$HERE/install.sh" "$PREV" "$(git -C "$HERE/.." rev-parse --verify main)"
