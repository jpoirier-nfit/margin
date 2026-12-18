#!/usr/bin/env bash
# Sets the app version in every version file: bash scripts/bump-version.sh X.Y.Z (task bump-version -- X.Y.Z).
# Edits files only; it never commits or pushes. BUMP_SKIP_CARGO_CHECK=1 skips the Cargo.lock check, for the
# script tests, which run on a copy of the version files without the crate.
set -Eeuo pipefail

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
done=0
# Puts every version file back unless the bump finished, then removes the backup. Runs on every exit,
# including a failure inside a function and Ctrl-C.
finish() {
  local f
  if [[ "$done" != 1 ]]; then
    for f in "${files[@]}"; do cp "${backup}/${f//\//_}" "${root}/${f}"; done
    rm -f "${root}"/{package.json,package-lock.json}.bump "${root}"/src-tauri/*.bump
    echo "bump-version: put the version files back as they were" >&2
  fi
  rm -rf "$backup"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for f in "${files[@]}"; do cp "${root}/${f}" "${backup}/${f//\//_}"; done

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

# Rewrites the TOML version line that release-lib.sh reads: the first in [package] of Cargo.toml (mode
# package) or the local margin entry of Cargo.lock (mode lock).
set_toml() {
  local file="$1" v="$2" found
  if [[ "$3" == lock ]]; then found="$(release_cargo_lock_version "$file")"; else found="$(release_cargo_toml_version "$file")"; fi
  [[ -n "$found" ]] || { echo "bump-version: no version line in ${file}" >&2; return 1; }
  awk -v n="${found%% *}" -v v="$v" 'NR == n { print "version = \"" v "\""; next } { print }' "$file" >"${file}.bump"
  mv "${file}.bump" "$file"
}

set_json "${root}/package.json" "$new" 1
set_json "${root}/package-lock.json" "$new" 2
set_json "${root}/src-tauri/tauri.conf.json" "$new" 1
set_toml "${root}/src-tauri/Cargo.toml" "$new" package
set_toml "${root}/src-tauri/Cargo.lock" "$new" lock

release_check_versions "$root" "$new"
if [[ "${BUMP_SKIP_CARGO_CHECK:-0}" != 1 ]]; then
  cargo metadata --offline --locked --format-version 1 --manifest-path "${root}/src-tauri/Cargo.toml" >/dev/null \
    || die "cargo metadata --offline --locked failed; if it could not resolve crates, run \`cargo fetch --manifest-path src-tauri/Cargo.toml\` and bump again"
fi
done=1

echo "Set version ${current} -> ${new} in:"
printf '  %s\n' "${files[@]}"
echo "Next: commit these on a branch, open a PR and merge it to main, then run Cut release with bump current to release ${new}."
