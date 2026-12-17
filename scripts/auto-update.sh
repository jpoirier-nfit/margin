#!/usr/bin/env bash
# Builds the local `main` branch (MARGIN_BRANCH overrides it, for tests) and installs it when it differs from the installed revision.
# Run by the LaunchAgent (scripts/agent.sh) whenever main moves; safe to run by hand.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="${MARGIN_REPO:-$(cd "$HERE/.." && pwd)}"
source "$HERE/status.sh"

CACHE="$HOME/Library/Caches/margin-build"
SRC="$CACHE/src"
LOG="$STATE_DIR/update.log"
mkdir -p "$CACHE" "$SRC"

BRANCH="${MARGIN_BRANCH:-main}"
rev="$(git -C "$REPO" rev-parse --verify "$BRANCH")"
installed="$(cat "$STATE_DIR/installed-rev" 2>/dev/null || true)"
[[ "$rev" != "$installed" ]] || exit 0

# One build at a time; a lock older than 30 minutes is stale.
LOCK="$CACHE/lock.d"
find "$LOCK" -maxdepth 0 -mmin +30 -exec rm -rf {} + 2>/dev/null || true
mkdir "$LOCK" 2>/dev/null || exit 0
fail() {
  write_status failed "$rev" "$(tail -n 12 "$LOG" | cut -c1-300)"
}
trap 'rm -rf "$LOCK"' EXIT
trap 'fail' ERR

: >"$LOG"
exec >>"$LOG" 2>&1
echo "== building ${rev:0:7} $(date)"
write_status building "$rev" "Building ${rev:0:7}"

# Build from the committed tree of main, never from a working directory with edits.
tmp="$(mktemp -d)"
git -C "$REPO" archive "$rev" | tar -x -C "$tmp"
rsync -a --delete --exclude node_modules --exclude dist "$tmp/" "$SRC/"
rm -rf "$tmp"

cd "$SRC"
export CARGO_TARGET_DIR="$CACHE/target"
# Compiled into the app so its "Check for update" button can find this repo.
export MARGIN_SRC_DIR="$REPO/src-tauri"
lock_hash="$(shasum package-lock.json | cut -d' ' -f1)"
if [[ ! -d node_modules || "$lock_hash" != "$(cat "$CACHE/lock-hash" 2>/dev/null || true)" ]]; then
  npm ci
  echo "$lock_hash" >"$CACHE/lock-hash"
fi

task check
npx tauri build --bundles app

"$HERE/install.sh" "$CACHE/target/release/bundle/macos/Margin.app" "$rev"
echo "== done ${rev:0:7}"
