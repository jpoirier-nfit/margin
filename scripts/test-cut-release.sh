#!/usr/bin/env bash
# Runs the shell of the Cut release steps (cut-release.yml: gate, commit, tag) and of release.yml's gate,
# taken from the workflow files as they are, against temporary git repositories. scripts/test-fake-gh.py
# stands in for the GitHub API, so what GitHub itself does is not tested here. Nothing here uses the network
# or this repository's refs. CUT_RELEASE_WORKFLOW and RELEASE_WORKFLOW point it at other copies of the
# workflows; test function names as arguments run only those tests.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "${here}/.." && pwd)"
cut_wf="${CUT_RELEASE_WORKFLOW:-${repo}/.github/workflows/cut-release.yml}"
release_wf="${RELEASE_WORKFLOW:-${repo}/.github/workflows/release.yml}"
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
check() { if eval "$2"; then pass; else fail "$1 (rc=${rc:-} err=${err:-})"; fi; }

# step_body <workflow> <step id>: prints the step's run script without its indentation.
step_body() {
  awk -v id="$2" '
    !found && $0 ~ "^ +id: " id "$" { found = 1; next }
    found && !inside && /^ +run: \|$/ { inside = 1; match($0, /^ +/); indent = RLENGTH + 2; next }
    inside {
      if ($0 ~ /^ *$/) { print ""; next }
      match($0, /^ +/)
      if (RLENGTH >= indent) { print substr($0, indent + 1); next }
      exit
    }' "$1"
}
for spec in "${cut_wf}:gate:check-gate" "${cut_wf}:commit:commit" "${cut_wf}:tag:tag" "${release_wf}:gate:release-gate"; do
  file="${spec%%:*}"; rest="${spec#*:}"
  step_body "$file" "${rest%%:*}" >"${tmp}/${rest#*:}.sh"
  [[ -s "${tmp}/${rest#*:}.sh" ]] || { echo "no run script for step ${rest%%:*} in ${file}" >&2; exit 1; }
done

mkdir -p "${tmp}/bin"
printf '#!/bin/sh\nexec python3 -I "%s" "$@"\n' "${here}/test-fake-gh.py" >"${tmp}/bin/gh"
chmod +x "${tmp}/bin/gh"

paths=(package-lock.json package.json src-tauri/Cargo.lock src-tauri/Cargo.toml src-tauri/tauri.conf.json)
base=123456.5.5
next=123456.5.6

# The seed commit: the version files set to $base, the release scripts, and two other files.
seed="${tmp}/seed"
mkdir -p "${seed}/src-tauri/src" "${seed}/scripts"
cp "${repo}/package.json" "${repo}/package-lock.json" "${seed}/"
cp "${repo}/src-tauri/Cargo.toml" "${repo}/src-tauri/Cargo.lock" "${repo}/src-tauri/tauri.conf.json" "${seed}/src-tauri/"
cp "${here}/release-lib.sh" "${here}/bump-version.sh" "${seed}/scripts/"
echo readme >"${seed}/README.md"
echo 'fn main() {}' >"${seed}/src-tauri/src/main.rs"
BUMP_SKIP_CARGO_CHECK=1 bash "${seed}/scripts/bump-version.sh" "$base" >/dev/null
git init -q -b main "$seed"
git -C "$seed" add -A
git -C "$seed" commit -q -m seed
sha="$(git -C "$seed" rev-parse HEAD)"
# What the check job uploads for a patch bump.
bumped="${tmp}/bumped"
cp -R "$seed" "$bumped"
BUMP_SKIP_CARGO_CHECK=1 bash "${bumped}/scripts/bump-version.sh" "$next" >/dev/null

# new_case: a fresh origin at the seed commit, and a workspace holding the patch bump's artifact.
new_case() {
  rm -rf "${tmp}/case"
  mkdir -p "${tmp}/case/ws/files/src-tauri" "${tmp}/case/runner"
  git clone -q --bare "$seed" "${tmp}/case/origin.git"
  local p
  for p in "${paths[@]}"; do cp "${bumped}/${p}" "${tmp}/case/ws/files/${p}"; done
}
origin() { git --git-dir="${tmp}/case/origin.git" "$@"; }
main_tip() { origin rev-parse refs/heads/main; }
output() { sed -n "s/^$1=//p" "${tmp}/case/out"; }

# run_step <script> <dir> [VAR=value...]: runs a step script in <dir>; sets rc and err.
run_step() {
  local script="$1" dir="$2"; shift 2
  : >"${tmp}/case/out"
  rc=0
  (cd "$dir" && env PATH="${tmp}/bin:${PATH}" FAKE_REPO="${tmp}/case/origin.git" FAKE_TMP="${tmp}/case/runner" \
    GH_TOKEN=test GITHUB_REPOSITORY=owner/margin GITHUB_OUTPUT="${tmp}/case/out" RUNNER_TEMP="${tmp}/case/runner" \
    "$@" bash "${tmp}/${script}.sh") >/dev/null 2>"${tmp}/case/err" || rc=$?
  err="$(cat "${tmp}/case/err")"
}
commit_step() { run_step commit "${tmp}/case/ws" BUMP=patch SHA="$sha" VERSION="$next" "$@"; }

# refused <name> <stderr text> [VAR=value...]: the commit step fails, says so, and leaves main alone.
refused() {
  local name="$1" text="$2"; shift 2
  commit_step "$@"
  check "$name" '[[ "$rc" != 0 && "$err" == *"$text"* && "$(main_tip)" == "$sha" && -z "$(output commit)" ]]'
}

test_commit_bumps_main() {
  local commit p
  new_case
  commit_step
  commit="$(output commit)"
  check "a patch bump fast-forwards main to the release commit" '[[ "$rc" == 0 && -n "$commit" && "$(main_tip)" == "$commit" ]]'
  check "the release commit's only parent is the checked commit" '[[ "$(origin rev-list --parents -n1 "$commit")" == "${commit} ${sha}" ]]'
  check "the release commit's message and bot identity" \
    '[[ "$(origin log -1 --format="%s|%an|%ae|%cn|%ce" "$commit")" == "chore: release v${next}|github-actions[bot]|41898282+github-actions[bot]@users.noreply.github.com|github-actions[bot]|41898282+github-actions[bot]@users.noreply.github.com" ]]'
  check "the release commit changes exactly the five version files" \
    '[[ "$(origin diff-tree -r --name-only --no-commit-id "$sha" "$commit" | LC_ALL=C sort)" == "$(printf "%s\n" "${paths[@]}")" ]]'
  for p in "${paths[@]}"; do
    check "${p} is committed byte for byte as bump-version.sh wrote it" 'origin show "${commit}:${p}" | cmp -s - "${bumped}/${p}"'
  done

  commit_step
  check "a re-run finds its own release commit on main and reuses it" \
    '[[ "$rc" == 0 && "$(output commit)" == "$commit" && "$(main_tip)" == "$commit" ]]'

  run_step tag "${tmp}/case/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "the tag step tags the release commit" '[[ "$rc" == 0 && "$(output tag)" == "v${next}" ]]'
  check "the tag is annotated and points at the release commit" \
    '[[ "$(origin cat-file -t "v${next}")" == tag && "$(origin rev-parse "v${next}^{commit}")" == "$commit" ]]'
  run_step tag "${tmp}/case/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "a re-run of the tag step accepts its own tag" '[[ "$rc" == 0 && "$(output tag)" == "v${next}" ]]'
}

test_commit_refuses_a_main_it_did_not_make() {
  local impostor
  new_case
  impostor="$(origin commit-tree "${sha}^{tree}" -p "$sha" -m "chore: release v${next}")"
  origin update-ref refs/heads/main "$impostor"
  commit_step
  check "a commit on main with the release message but another tree is not reused" \
    '[[ "$rc" != 0 && "$err" == *"main moved"* && "$(main_tip)" == "$impostor" && -z "$(output commit)" ]]'
}

test_current() {
  new_case
  run_step commit "${tmp}/case/ws" BUMP=current SHA="$sha" VERSION="$base"
  check "current makes no commit and hands on the checked commit" \
    '[[ "$rc" == 0 && "$(output commit)" == "$sha" && "$(main_tip)" == "$sha" ]]'
  run_step commit "${tmp}/case/ws" BUMP=current SHA="$sha" VERSION="$next"
  check "current refuses a version the files do not say" '[[ "$rc" != 0 && "$err" == *"the check job says"* ]]'
  origin update-ref refs/heads/main "$(origin commit-tree "${sha}^{tree}" -p "$sha" -m other)"
  run_step commit "${tmp}/case/ws" BUMP=current SHA="$sha" VERSION="$base"
  check "current refuses when main moved" '[[ "$rc" != 0 && "$err" == *"main moved"* && -z "$(output commit)" ]]'
}

test_commit_refuses_when_main_moves() {
  local other
  new_case
  other="$(origin commit-tree "${sha}^{tree}" -p "$sha" -m other)"
  origin update-ref refs/heads/main "$other"
  commit_step
  check "main moved before the job: refused, main untouched" \
    '[[ "$rc" != 0 && "$err" == *"main moved"* && "$(main_tip)" == "$other" && -z "$(output commit)" ]]'

  new_case
  commit_step FAKE_MOVE_MAIN=commit
  check "main moved while the commit was made: refused before the update" \
    '[[ "$rc" != 0 && "$err" == *"nothing was changed"* && "$err" != *"could not move main"* && "$(origin log -1 --format=%s refs/heads/main)" == "someone else" && -z "$(output commit)" ]]'

  new_case
  commit_step FAKE_MOVE_MAIN=patch
  check "main moved at the update: the fast-forward is refused" \
    '[[ "$rc" != 0 && "$err" == *"could not move main"* && "$(origin log -1 --format=%s refs/heads/main)" == "someone else" && -z "$(output commit)" ]]'
}

test_commit_recomputes_the_version() {
  new_case
  refused "a version the check job got wrong is refused" "the check job says" VERSION="$(release_next_version "$base" minor)"
  new_case
  refused "a version with a leading zero is refused" "bad version" VERSION=123456.5.06
  new_case
  refused "an unknown bump is refused" "unknown bump" BUMP=build
  new_case
  origin tag "v${next}" "$sha"
  refused "an existing tag for the version is refused" "already exists"
  new_case
  origin tag v123457.0.0 "$sha"
  refused "a version below the highest tag is refused" "not greater than the highest release tag"
}

# edit <file> <perl program>: edits one artifact file in place.
edit() { perl -0pi -e "$2" "${tmp}/case/ws/files/$1"; }

test_commit_checks_what_the_files_mean() {
  new_case
  edit package.json "s/\n  \"version\": \"${next}\",//; s/(\"dependencies\": \\{\n)/\$1    \"version\": \"${next}\",\n/"
  refused "package.json: the version moved into dependencies is refused" "package.json from the check job"
  new_case
  edit src-tauri/Cargo.toml "s/^version = \"${next}\"\n//m; s/^(\\[dependencies\\]\n)/\$1version = \"${next}\"\n/m"
  refused "Cargo.toml: the version moved under [dependencies] is refused" "Cargo.toml from the check job"
  new_case
  cp "${seed}/package-lock.json" "${tmp}/case/ws/files/package-lock.json"
  edit package-lock.json "my \$n = 0; s/(\"version\": \")[^\"]*\"/++\$n > 2 && \$n <= 4 ? \"\${1}${next}\\\"\" : \$&/ge"
  refused "package-lock.json: two dependency versions changed instead of the root ones is refused" "package-lock.json from the check job"
  new_case
  edit src-tauri/Cargo.lock "s/(\nname = \"(?!margin\")[^\"]*\"\nversion = \")[^\"]*\"/\${1}${next}\"/"
  refused "Cargo.lock: another crate's version changed is refused" "Cargo.lock from the check job"
  new_case
  cp "${seed}/package.json" "${tmp}/case/ws/files/package.json"
  refused "an unbumped file is refused" "package.json from the check job"
  new_case
  printf '\n' >>"${tmp}/case/ws/files/src-tauri/tauri.conf.json"
  refused "a byte added outside the version is refused" "tauri.conf.json from the check job"
}

test_commit_checks_the_artifact_files() {
  new_case
  echo x >"${tmp}/case/ws/files/extra.txt"
  refused "an extra file is refused" "exactly the five"
  new_case
  mkdir "${tmp}/case/ws/files/.git"
  echo x >"${tmp}/case/ws/files/.git/config"
  refused "an extra hidden file is refused" "exactly the five"
  new_case
  rm "${tmp}/case/ws/files/src-tauri/Cargo.lock"
  refused "a missing file is refused" "exactly the five"
  new_case
  ln -s /etc/hosts "${tmp}/case/ws/files/link"
  refused "a symlink is refused" "not a plain file"
}

test_tag_refuses_a_tag_it_did_not_make() {
  local commit
  new_case
  commit_step
  commit="$(output commit)"
  origin tag "v${next}" "$sha"
  run_step tag "${tmp}/case/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "an existing tag elsewhere is refused and kept" \
    '[[ "$rc" != 0 && "$err" == *"check what it points at"* && "$(origin rev-parse "v${next}")" == "$sha" && -z "$(output tag)" ]]'
}

# gate_case <bump> <want version or "refused"> <name> [text]: runs cut-release's gate in a clone of origin.
gate_case() {
  # shellcheck disable=SC2034 # text is read by the check expressions
  local bump="$1" want="$2" name="$3" text="${4:-}" co="${tmp}/case/co"
  rm -rf "$co"
  git clone -q "${tmp}/case/origin.git" "$co"
  run_step check-gate "$co" BUMP="$bump" GITHUB_SHA="$sha"
  if [[ "$want" == refused ]]; then
    check "gate: ${name}" '[[ "$rc" != 0 && "$err" == *"$text"* && -z "$(output version)" ]]'
  else
    check "gate: ${name}" '[[ "$rc" == 0 && "$(output version)" == "$want" && "$(output sha)" == "$sha" && "$(output previous)" == "$base" ]]'
  fi
}

test_gate() {
  new_case
  gate_case patch refused "a bump with no tags at all, while the files say an untagged version" "bump current"
  origin tag v123456.5.4 "$sha"
  gate_case current "$base" "current releases the version the files say"
  gate_case patch refused "a bump past an untagged version above every tag" "bump current"
  gate_case bogus refused "an unknown bump" "unknown bump"
  origin tag "v${base}" "$sha"
  gate_case current refused "current when the files' version is tagged" "already exists"
  gate_case patch "$next" "patch"
  gate_case minor 123456.6.0 "minor"
  gate_case major 123457.0.0 "major"
  origin tag -d "v${base}" >/dev/null
  origin tag v123456.9.0 "$sha"
  gate_case patch refused "a bump not above the highest tag" "not greater than the highest release tag"
  gate_case major 123457.0.0 "a bump past an untagged version below the highest tag"
  rm -rf "${tmp}/case/co"
  git clone -q "${tmp}/case/origin.git" "${tmp}/case/co"
  origin update-ref refs/heads/main "$(origin commit-tree "${sha}^{tree}" -p "$sha" -m other)"
  run_step check-gate "${tmp}/case/co" BUMP=major GITHUB_SHA="$sha"
  check "gate: main moved" '[[ "$rc" != 0 && "$err" == *"main moved"* && -z "$(output version)" ]]'
}

# release_case <expect ok|fail> <name> <tag to check out> [VAR=value...]: runs release.yml's gate in a clone.
release_case() {
  local expect="$1" name="$2" tag="$3" co="${tmp}/case/co"; shift 3
  rm -rf "$co"
  git clone -q "${tmp}/case/origin.git" "$co"
  git -C "$co" checkout -q "$tag"
  run_step release-gate "$co" TAG="$tag" "$@"
  if [[ "$expect" == ok ]]; then check "release gate: ${name}" '[[ "$rc" == 0 ]]'; else check "release gate: ${name}" '[[ "$rc" != 0 ]]'; fi
}

test_release_gate() {
  local commit side
  new_case
  commit_step
  commit="$(output commit)"
  run_step tag "${tmp}/case/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  local called=(EVENT=workflow_call GITHUB_REF=refs/heads/main GITHUB_SHA="$sha")
  release_case ok "called with the release commit" "v${next}" "${called[@]}" SHA="$commit"
  release_case fail "called with the pre-bump commit" "v${next}" "${called[@]}" SHA="$sha"
  release_case fail "called with no commit" "v${next}" "${called[@]}" SHA=
  release_case fail "called from a branch" "v${next}" EVENT=workflow_call GITHUB_REF=refs/heads/x GITHUB_SHA="$sha" SHA="$commit"
  release_case ok "a pushed tag" "v${next}" EVENT=push GITHUB_REF="refs/tags/v${next}" GITHUB_SHA="$commit" SHA=
  release_case fail "a pushed tag whose run is for another commit" "v${next}" EVENT=push GITHUB_REF="refs/tags/v${next}" GITHUB_SHA="$sha" SHA=
  side="$(origin commit-tree "${commit}^{tree}" -p "$sha" -m side)"
  origin tag -d "v${next}" >/dev/null
  origin tag -a -m side "v${next}" "$side"
  release_case fail "a tag off main's first-parent history" "v${next}" "${called[@]}" SHA="$side"
}

# Runs every test, or only the ones named as arguments.
tests=(test_commit_bumps_main test_commit_refuses_a_main_it_did_not_make test_current test_commit_refuses_when_main_moves
  test_commit_recomputes_the_version test_commit_checks_what_the_files_mean test_commit_checks_the_artifact_files
  test_tag_refuses_a_tag_it_did_not_make test_gate test_release_gate)
[[ $# -eq 0 ]] || tests=("$@")
for t in "${tests[@]}"; do "$t"; done

echo "cut release step tests: ${passed} passed, ${failed} failed"
[[ "$failed" -eq 0 ]]
