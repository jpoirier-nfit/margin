#!/usr/bin/env bash
# Sets the app version in every version file: bash scripts/bump-version.sh X.Y.Z (task bump-version -- X.Y.Z).
# Edits files only; it never commits or pushes. BUMP_SKIP_CARGO_CHECK=1 skips the Cargo.lock check, for the
# script tests, which run on a copy of the version files without the crate.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/release-lib.sh
source "${root}/scripts/release-lib.sh"

die() { echo "bump-version: $1" >&2; exit 1; }

[[ $# -eq 1 ]] || die "usage: task bump-version -- X.Y.Z"
new="$1"
release_valid_version "$new" || die "'${new}' is not a version like 1.2.3 (no leading v or zeros)"
current="$(release_field_version "$root" package.json json:.version)"
release_valid_version "$current" || die "package.json version '${current}' is not X.Y.Z; fix it by hand"
release_version_gt "$new" "$current" || die "${new} is not greater than the current version ${current}"

files=(package.json package-lock.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json)
backup="$(mktemp -d)"
restore() {
  local f
  for f in "${files[@]}"; do cp "${backup}/${f//\//_}" "${root}/${f}"; done
  echo "bump-version: put the version files back as they were" >&2
}
cleanup() { rm -rf "$backup"; }
trap cleanup EXIT
for f in "${files[@]}"; do cp "${root}/${f}" "${backup}/${f//\//_}"; done
trap 'restore' ERR

# Replaces the first $3 `"version": "..."` values in JSON file $1 with $2, then refuses unless the
# result parses to the original with exactly .version (and, for the lock, packages[""].version) set.
set_json() {
  node -e '
    const fs = require("fs");
    const [file, v, count] = process.argv.slice(1);
    const text = fs.readFileSync(file, "utf8");
    const want = JSON.parse(text);
    want.version = v;
    if (count === "2") want.packages[""].version = v;
    let seen = 0;
    const out = text.replace(/("version":\s*)"[^"]*"/g, (m, key) => (seen++ < Number(count) ? key + JSON.stringify(v) : m));
    if (JSON.stringify(JSON.parse(out)) !== JSON.stringify(want)) {
      console.error(`bump-version: ${file}: the version fields are not where expected; edit it by hand`);
      process.exit(1);
    }
    fs.writeFileSync(file + ".bump", out);
    fs.renameSync(file + ".bump", file);
  ' "$1" "$2" "$3"
}

# Rewrites one TOML version line: the first in [package] (mode package) or the one right after
# name = "margin" (mode lock).
set_toml() {
  local file="$1" v="$2" mode="$3"
  awk -v v="$v" -v mode="$mode" '
    /^\[/ { section = $0 }
    !done && /^version = "/ && ((mode == "package" && section == "[package]") || (mode == "lock" && prev == "name = \"margin\"")) {
      print "version = \"" v "\""; done = 1; prev = $0; next
    }
    { print; prev = $0 }
    END { exit done ? 0 : 1 }
  ' "$file" >"${file}.bump" || { rm -f "${file}.bump"; echo "bump-version: no version line in ${file}" >&2; return 1; }
  mv "${file}.bump" "$file"
}

set_json "${root}/package.json" "$new" 1
set_json "${root}/package-lock.json" "$new" 2
set_json "${root}/src-tauri/tauri.conf.json" "$new" 1
set_toml "${root}/src-tauri/Cargo.toml" "$new" package
set_toml "${root}/src-tauri/Cargo.lock" "$new" lock

release_check_versions "$root" "$new"
if [[ "${BUMP_SKIP_CARGO_CHECK:-0}" != 1 ]]; then
  cargo metadata --offline --locked --format-version 1 --manifest-path "${root}/src-tauri/Cargo.toml" >/dev/null
fi
trap - ERR

echo "Set version ${current} -> ${new} in:"
printf '  %s\n' "${files[@]}"
echo "Next: commit these on a branch, open a PR and merge it to main, then run Cut release with ${new}."
