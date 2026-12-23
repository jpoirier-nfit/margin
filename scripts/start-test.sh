#!/usr/bin/env bash
# start-test.sh <app bundle>: starts a built Margin bundle and requires it to still be running
# START_TEST_SECONDS (default 30) later, then stops it (TERM, then KILL after 10 seconds). Exits non-zero,
# printing the app's output, when the bundle is missing or the app exits early. This proves the app
# launches, not that any feature works. Used by release.yml (Margin.app) and pr-checks.yml (Margin-dev.app).
#
# The app runs with HOME and CFFIXED_USER_HOME set to a new temporary folder, removed afterwards, so its
# state folder (Library/Application Support/Margin, bridge.json), caches and window state are never those
# of a Margin installed on the machine. The bridge still asks for its usual port first and takes another
# one when that port is busy.
set -euo pipefail

fail() { echo "start test: $1" >&2; exit 1; }
alive() { local s; s="$(ps -o stat= -p "$1" 2>/dev/null)" || return 1; [[ -n "$s" && "$s" != Z* ]]; }

[[ $# == 1 && -n "$1" ]] || fail "usage: start-test.sh <app bundle>"
app="${1%/}"
seconds="${START_TEST_SECONDS:-30}"
[[ "$seconds" =~ ^[1-9][0-9]{0,3}$ ]] || fail "START_TEST_SECONDS must be a whole number from 1 to 9999, not '${seconds}'"
[[ -d "$app" ]] || fail "no ${app} after the build"
plist="${app}/Contents/Info.plist"
[[ -f "$plist" ]] || fail "no ${plist}"
exe="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")" \
  || fail "cannot read CFBundleExecutable from ${plist}"
[[ -n "$exe" && "$exe" != */* ]] || fail "bad CFBundleExecutable '${exe}' in ${plist}"
bin="${app}/Contents/MacOS/${exe}"
[[ -f "$bin" && -x "$bin" ]] || fail "${bin} is not an executable"
name="$(basename "$app")"

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/margin-start-test.XXXXXX")"
home="${work}/home"
log="${work}/start.log"
mkdir -p "${home}/Library/Application Support" "${home}/Library/Caches" "${home}/Library/Preferences"
pid=""

# Stops the app if it is still running: TERM, then KILL after 10 seconds.
stop_app() {
  [[ -n "$pid" ]] || return 0
  if alive "$pid"; then
    kill -TERM "$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do alive "$pid" || break; sleep 1; done
    if alive "$pid"; then kill -KILL "$pid" 2>/dev/null || true; fi
  fi
  wait "$pid" 2>/dev/null || true
}
# Whatever ends the script, the app is stopped and the temporary folder removed.
trap 'stop_app; rm -rf "$work"' EXIT

HOME="$home" CFFIXED_USER_HOME="$home" "$bin" >"$log" 2>&1 &
pid=$!
sleep "$seconds"
if ! alive "$pid"; then
  rc=0; wait "$pid" || rc=$?
  pid=""
  cat "$log"
  fail "${name} exited within ${seconds} seconds of starting (exit ${rc})"
fi
echo "${name} (pid ${pid}) is still running after ${seconds} seconds; stopping it"
stop_app
pid=""
cat "$log"
