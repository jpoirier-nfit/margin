#!/usr/bin/env bash
# Tests scripts/start-test.sh against fake app bundles in a temporary folder (macOS: it uses PlistBuddy).
# Nothing here starts Margin or touches the network.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${START_TEST_SCRIPT:-${here}/start-test.sh}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export START_TEST_SECONDS=1 RUNNER_TEMP="$tmp"

passed=0
failed=0
ok() { passed=$((passed + 1)); }
bad() { failed=$((failed + 1)); echo "FAIL: $1" >&2; }

# fake_app <name> <executable body>: a bundle whose executable runs <body> under bash.
fake_app() {
  local app="${tmp}/$1.app"
  mkdir -p "${app}/Contents/MacOS"
  cat >"${app}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>fake</string></dict></plist>
EOF
  printf '#!/bin/bash\n%s\n' "$2" >"${app}/Contents/MacOS/fake"
  chmod +x "${app}/Contents/MacOS/fake"
  printf '%s' "$app"
}

# run <name> <expect 0|1> <app> [extra env assignments]: runs the script, keeps its output in $out.
run() {
  local name="$1" want="$2" app="$3" rc=0
  shift 3
  out="$(env "$@" bash "$script" "$app" 2>&1)" || rc=$?
  if [[ "$want" == 0 && "$rc" == 0 ]] || [[ "$want" == 1 && "$rc" != 0 ]]; then ok; else bad "${name}: rc=${rc} ${out}"; fi
}

# Stays up: passes, and is stopped afterwards (its pid file names a process that is gone).
up="$(fake_app up "echo \$\$ >\"${tmp}/up.pid\"; echo home=\$HOME cf=\$CFFIXED_USER_HOME; exec sleep 300")"
run "app that stays up passes" 0 "$up"
[[ "$out" == *"still running after 1 seconds"* ]] && ok || bad "stays up: no running message: ${out}"
if ps -p "$(cat "${tmp}/up.pid")" >/dev/null 2>&1; then bad "the app was not stopped"; else ok; fi
# Its HOME is a temporary folder, not the caller's, and is removed afterwards.
fake_home="$(sed -n 's/^home=\([^ ]*\) .*/\1/p' <<<"$out")"
[[ -n "$fake_home" && "$fake_home" != "$HOME" && "$fake_home" == "${tmp}/"* ]] && ok || bad "HOME was '${fake_home}'"
[[ "$out" == *"cf=${fake_home}"* ]] && ok || bad "CFFIXED_USER_HOME is not the temporary HOME: ${out}"
[[ ! -e "$fake_home" ]] && ok || bad "temporary HOME ${fake_home} left behind"

# Ignores TERM: still stopped (KILL after 10 seconds).
stubborn="$(fake_app stubborn "echo \$\$ >\"${tmp}/stubborn.pid\"; trap '' TERM; while :; do sleep 1; done")"
run "app that ignores TERM passes" 0 "$stubborn"
if ps -p "$(cat "${tmp}/stubborn.pid")" >/dev/null 2>&1; then bad "the TERM-ignoring app was not killed"; else ok; fi

# Exits early: fails, with its output and exit code.
crash="$(fake_app crash 'echo boom; exit 3')"
run "app that exits early fails" 1 "$crash"
[[ "$out" == *boom* && "$out" == *"exit 3"* ]] && ok || bad "crash output: ${out}"

# Exits 0 early: still a failure.
quits="$(fake_app quits 'exit 0')"
run "app that exits 0 early fails" 1 "$quits"

# Missing bundle, missing plist, missing executable, bad seconds, no argument.
run "missing bundle fails" 1 "${tmp}/none.app"
[[ "$out" == *"no ${tmp}/none.app after the build"* ]] && ok || bad "missing bundle message: ${out}"
mkdir -p "${tmp}/noplist.app/Contents"
run "missing Info.plist fails" 1 "${tmp}/noplist.app"
noexe="$(fake_app noexe 'exit 0')"
rm "${noexe}/Contents/MacOS/fake"
run "missing executable fails" 1 "$noexe"
run "bad START_TEST_SECONDS fails" 1 "$up" START_TEST_SECONDS=0
run "non-numeric START_TEST_SECONDS fails" 1 "$up" 'START_TEST_SECONDS=1;true'
rc=0; bash "$script" >/dev/null 2>&1 || rc=$?
[[ "$rc" != 0 ]] && ok || bad "no argument passed"

echo "start-test: ${passed} passed, ${failed} failed"
[[ "$failed" == 0 ]]
