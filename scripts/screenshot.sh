#!/usr/bin/env bash
# Renders docs/screenshot.png (or the path given) from the real UI and a fake project (src/screenshot/fake.ts).
# SCENE=notes|search|diff|pins|light|create|reopen|tabs|doctabs|git|fetcherror|authdialog|repos|float|balance|maximize|minimums|dragover|dragover-light|ops|hidden|popups
# |files-drag|files-menu|files-conflict|files-settings|files-settings-light|files-toast|views-plus|views-options|views-options-light|web|web-down|web-settings|panectl
# renders that state instead. WIDTH and HEIGHT set the window size in pixels (default 1560x940).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/docs/screenshot.png}"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PORT="${PORT:-4173}"

cd "$ROOT"
npx vite build --config vite.screenshot.config.ts >/dev/null
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory dist-screenshot >/dev/null 2>&1 &
server=$!
trap 'kill $server 2>/dev/null || true' EXIT
sleep 1

mkdir -p "$(dirname "$OUT")"
"$CHROME" --headless=new --disable-gpu --hide-scrollbars \
  --window-size="${WIDTH:-1560},${HEIGHT:-940}" --force-device-scale-factor=2 \
  --default-background-color=00000000 --virtual-time-budget=6000 \
  --screenshot="$OUT" "http://127.0.0.1:$PORT/screenshot.html?scene=${SCENE:-main}" >/dev/null 2>&1
echo "wrote $OUT"
