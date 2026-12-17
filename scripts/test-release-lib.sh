#!/usr/bin/env bash
# Tests for scripts/release-lib.sh and scripts/bump-version.sh. Every git repository and file they touch is
# in a temporary directory; nothing here reads or writes this repository's refs or uses the network.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "${here}/.." && pwd)"
# shellcheck source=scripts/release-lib.sh
source "${here}/release-lib.sh"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid

passed=0
failed=0
pass() { passed=$((passed + 1)); }
fail() { failed=$((failed + 1)); echo "FAIL: $1" >&2; }
# expect_ok <name> <command...>: the command must succeed. expect_fail <name> <command...>: it must fail.
expect_ok() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then pass; else fail "$name"; fi; }
expect_fail() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then fail "$name"; else pass; fi; }
equal() { if [[ "$2" == "$3" ]]; then pass; else fail "$1: got '$2', want '$3'"; fi; }

test_valid_versions() {
  local v
  for v in 0.0.0 1.2.3 0.10.0 10.20.30 123456789.0.1; do
    expect_ok "valid version ${v}" release_valid_version "$v"
  done
}

test_invalid_versions() {
  local v long
  long="$(printf '1%.0s' $(seq 1 200)).0.0"
  for v in '' v1.0.0 ' 1.0.0' '1.0.0 ' '1.0.0 --force' '1.0.0; rm -rf /' '1.0.0$(id)' 1.0 1.0.0.0 \
    01.0.0 1.00.0 1.0.0-rc.1 1.0.0+build a.b.c '1..0' "1.0.0"$'\n'"2.0.0" $'\xd9\xa1.0.0' $'\xef\xbc\x91.0.0' \
    1234567890.0.0 "$long"; do
    expect_fail "invalid version '${v}'" release_valid_version "$v"
  done
}

test_version_compare() {
  expect_ok "0.10.0 > 0.9.0" release_version_gt 0.10.0 0.9.0
  expect_ok "1.0.0 > 0.99.99" release_version_gt 1.0.0 0.99.99
  expect_ok "0.2.1 > 0.2.0" release_version_gt 0.2.1 0.2.0
  expect_ok "2.0.0 > 1.9.9" release_version_gt 2.0.0 1.9.9
  expect_fail "0.9.0 > 0.10.0" release_version_gt 0.9.0 0.10.0
  expect_fail "equal is not greater" release_version_gt 0.2.0 0.2.0
  expect_fail "lower is not greater" release_version_gt 0.1.9 0.2.0
  expect_fail "invalid left side" release_version_gt v1.0.0 0.1.0
  expect_fail "invalid right side" release_version_gt 1.0.0 x
}

test_highest_tag() {
  equal "highest of a tag list" "$(printf '%s\n' v0.1.0 v0.9.0 v0.10.0 vjunk v01.0.0 v2.0.0-rc 3.0.0 | release_highest_tag)" 0.10.0
  equal "highest of ls-remote output" \
    "$(printf 'aaa\trefs/tags/v0.2.0\naaa\trefs/tags/v0.2.0^{}\nbbb\trefs/tags/v0.12.1\nccc\trefs/tags/other\n' | release_highest_tag)" 0.12.1
  equal "no tags" "$(printf '' | release_highest_tag)" ''
}

test_tag_exists() {
  local origin="${tmp}/origin.git" work="${tmp}/work" other="${tmp}/other" rc
  git init -q --bare -b main "$origin"
  git init -q -b main "$work"
  git -C "$work" commit -q --allow-empty -m one
  git -C "$work" remote add origin "$origin"
  git -C "$work" push -q origin main
  git -C "$work" tag -a -m local v1.0.0

  expect_ok "tag exists locally" release_tag_exists "$work" v1.0.0
  rc=0; release_tag_exists "$work" v2.0.0 2>/dev/null || rc=$?
  equal "tag absent locally and on origin" "$rc" 1

  git clone -q "$origin" "$other"
  git -C "$other" tag v3.0.0
  git -C "$other" push -q origin v3.0.0
  expect_fail "origin-only tag is not local" git -C "$work" rev-parse --quiet --verify refs/tags/v3.0.0
  expect_ok "tag exists on origin only" release_tag_exists "$work" v3.0.0

  git -C "$work" remote set-url origin "${tmp}/missing.git"
  rc=0; release_tag_exists "$work" v4.0.0 2>/dev/null || rc=$?
  equal "unreachable origin is an error, not absent" "$rc" 2
}

copy_version_files() {
  mkdir -p "$1/src-tauri" "$1/scripts"
  cp "${repo}/package.json" "${repo}/package-lock.json" "$1/"
  cp "${repo}/src-tauri/Cargo.toml" "${repo}/src-tauri/Cargo.lock" "${repo}/src-tauri/tauri.conf.json" "$1/src-tauri/"
  cp "${here}/release-lib.sh" "${here}/bump-version.sh" "$1/scripts/"
}

test_files_agree_and_disagree() {
  local dir="${tmp}/agree" current
  copy_version_files "$dir"
  current="$(release_field_version "$dir" package.json json:.version)"
  expect_ok "the repository's version files agree" release_check_versions "$dir" "$current"
  expect_fail "a different version does not match" release_check_versions "$dir" 99.0.0

  awk '!done && /^version = "/ { print "version = \"99.0.0\""; done = 1; next } { print }' \
    "${dir}/src-tauri/Cargo.toml" >"${dir}/Cargo.toml.new"
  mv "${dir}/Cargo.toml.new" "${dir}/src-tauri/Cargo.toml"
  expect_fail "Cargo.toml disagreeing fails" release_check_versions "$dir" "$current"
  equal "the disagreeing file is named" \
    "$(release_check_versions "$dir" "$current" 2>&1 || true)" "src-tauri/Cargo.toml says 99.0.0, not ${current}"

  rm "${dir}/src-tauri/tauri.conf.json"
  expect_fail "a missing file fails" release_check_versions "$dir" "$current"
}

test_bump_version() {
  local dir="${tmp}/bump" before="${tmp}/before" current major minor next changed
  copy_version_files "$dir"
  copy_version_files "$before"
  current="$(release_field_version "$dir" package.json json:.version)"
  IFS=. read -r major minor _ <<<"$current"
  next="${major}.$((minor + 1)).0"

  expect_fail "bump refuses an equal version" env BUMP_SKIP_CARGO_CHECK=1 bash "${dir}/scripts/bump-version.sh" "$current"
  expect_fail "bump refuses an invalid version" env BUMP_SKIP_CARGO_CHECK=1 bash "${dir}/scripts/bump-version.sh" "v${next}"
  expect_fail "bump refuses two arguments" env BUMP_SKIP_CARGO_CHECK=1 bash "${dir}/scripts/bump-version.sh" "$next" --force
  expect_ok "refused bumps change nothing" diff -r "$before" "$dir"

  expect_ok "bump to ${next}" env BUMP_SKIP_CARGO_CHECK=1 bash "${dir}/scripts/bump-version.sh" "$next"
  expect_ok "all fields match after the bump" release_check_versions "$dir" "$next"
  changed="$(diff -r "$before" "$dir" | grep -c '^>' || true)"
  equal "the bump changes exactly six lines" "$changed" 6
  expect_ok "the bump leaves Cargo.lock's other entries alone" \
    bash -c 'diff "$1" "$2" | grep "^[<>]" | grep -v "^[<>] version = " | grep -q . && exit 1 || exit 0' _ \
    "${before}/src-tauri/Cargo.lock" "${dir}/src-tauri/Cargo.lock"
  expect_fail "a second bump to the same version is refused" env BUMP_SKIP_CARGO_CHECK=1 bash "${dir}/scripts/bump-version.sh" "$next"
}

test_valid_versions
test_invalid_versions
test_version_compare
test_highest_tag
test_tag_exists
test_files_agree_and_disagree
test_bump_version

echo "release script tests: ${passed} passed, ${failed} failed"
[[ "$failed" -eq 0 ]]
