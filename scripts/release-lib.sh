# shellcheck shell=bash
# Release checks shared by scripts/bump-version.sh and the release workflows. Source it; it defines
# functions only. Runs on the macOS bash 3.2 as well as on CI runners.

# The version files and the field in each, one per line: label, file, how to read it.
RELEASE_VERSION_FIELDS='package.json|package.json|json:.version
package-lock.json|package-lock.json|json:.version
package-lock.json packages[""]|package-lock.json|json:.packages[""].version
src-tauri/Cargo.toml|src-tauri/Cargo.toml|cargo-toml
src-tauri/Cargo.lock (margin)|src-tauri/Cargo.lock|cargo-lock
src-tauri/tauri.conf.json|src-tauri/tauri.conf.json|json:.version'

# X.Y.Z with no leading v, no leading zeros, at most 9 digits per part. The digits are listed
# rather than written as a range so no locale can widen them.
release_valid_version() {
  local d='[0123456789]' n
  n="(0|[123456789]${d}{0,8})"
  [[ "$1" =~ ^${n}\.${n}\.${n}$ ]]
}

# True when version $1 is strictly greater than version $2. Both must be valid.
release_version_gt() {
  local a1 a2 a3 b1 b2 b3
  release_valid_version "$1" && release_valid_version "$2" || return 2
  IFS=. read -r a1 a2 a3 <<<"$1"
  IFS=. read -r b1 b2 b3 <<<"$2"
  ((a1 != b1)) && { ((a1 > b1)); return; }
  ((a2 != b2)) && { ((a2 > b2)); return; }
  ((a3 > b3))
}

# Prints the version after $1 for bump kind $2 (major, minor or patch): 1.2.3 gives 2.0.0, 1.3.0 or 1.2.4.
# Returns 2, printing nothing, when $1 is not valid, $2 is another word, or the result needs a tenth digit.
release_next_version() {
  local a b c next
  release_valid_version "$1" || return 2
  IFS=. read -r a b c <<<"$1"
  case "$2" in
    major) next="$((a + 1)).0.0" ;;
    minor) next="${a}.$((b + 1)).0" ;;
    patch) next="${a}.${b}.$((c + 1))" ;;
    *) return 2 ;;
  esac
  release_valid_version "$next" || return 2
  printf '%s\n' "$next"
}

# Reads tag names (v1.2.3, refs/tags/v1.2.3, or `git ls-remote --tags` lines) on stdin and prints
# the highest valid version without the v. Prints nothing when there is none.
release_highest_tag() {
  local line name best=''
  while IFS= read -r line || [[ -n "$line" ]]; do
    name="${line##*[[:space:]]}"
    name="${name#refs/tags/}"
    name="${name%^\{\}}"
    [[ "$name" == v* ]] || continue
    release_valid_version "${name#v}" || continue
    if [[ -z "$best" ]] || release_version_gt "${name#v}" "$best"; then
      best="${name#v}"
    fi
  done
  [[ -z "$best" ]] || printf '%s\n' "$best"
}

# Exit 0 when tag $2 exists in the repository at $1 or on its origin, 1 when it exists in neither,
# 2 when origin cannot be asked.
release_tag_exists() {
  local dir="$1" tag="$2" rc=0
  git -C "$dir" rev-parse --quiet --verify "refs/tags/${tag}" >/dev/null && return 0
  git -C "$dir" ls-remote --exit-code --tags origin "refs/tags/${tag}" >/dev/null || rc=$?
  case "$rc" in
    0) return 0 ;;
    2) return 1 ;;
    *) echo "cannot list tags on origin (git ls-remote exit ${rc})" >&2; return 2 ;;
  esac
}

# Prints "<line number> <version>" for the first version line in the [package] section of Cargo.toml $1.
release_cargo_toml_version() {
  awk '/^\[/ { section = $0 }
       section == "[package]" && /^version = "/ { v = $0; sub(/^version = "/, "", v); sub(/"$/, "", v); print NR, v; exit }' "$1"
}

# Prints "<line number> <version>" for the version line of the local `margin` package in Cargo.lock $1:
# the [[package]] entry named exactly margin that has no `source =` line (registry and git crates have one).
release_cargo_lock_version() {
  awk 'function check() { if (name == "margin" && !source && line) { print line, version; found = 1; exit } }
       /^\[\[package\]\]$/ { check(); name = ""; source = 0; line = 0; version = ""; next }
       /^name = "/ { name = $0; sub(/^name = "/, "", name); sub(/"$/, "", name) }
       /^version = "/ { version = $0; sub(/^version = "/, "", version); sub(/"$/, "", version); line = NR }
       /^source = / { source = 1 }
       END { if (!found) check() }' "$1"
}

# Prints the version one field holds: release_field_version <root> <file> <how>.
release_field_version() {
  local path="$1/$2" how="$3" found
  [[ -f "$path" ]] || return 0
  case "$how" in
    json:*) jq -r "${how#json:} // empty" "$path" ;;
    cargo-toml) found="$(release_cargo_toml_version "$path")"; [[ -z "$found" ]] || printf '%s\n' "${found#* }" ;;
    cargo-lock) found="$(release_cargo_lock_version "$path")"; [[ -z "$found" ]] || printf '%s\n' "${found#* }" ;;
  esac
}

# Prints "label<TAB>version" for every version field under root $1.
release_file_versions() {
  local label file how
  while IFS='|' read -r label file how; do
    printf '%s\t%s\n' "$label" "$(release_field_version "$1" "$file" "$how")"
  done <<<"$RELEASE_VERSION_FIELDS"
}

# True when every version field under root $1 says version $2; names each one that does not.
release_check_versions() {
  local label version bad=0
  while IFS=$'\t' read -r label version; do
    if [[ "$version" != "$2" ]]; then
      echo "${label} says ${version:-<none>}, not $2" >&2
      bad=1
    fi
  done < <(release_file_versions "$1")
  return "$bad"
}
