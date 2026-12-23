#!/usr/bin/env bash
# Runs the shell of the Cut release steps (cut-release.yml: gate, commit, tag) and of release.yml's gate,
# checksum and draft steps, taken from the workflow files as they are, against temporary git repositories.
# scripts/test-fake-gh.py and a smaller fake gh stand in for GitHub, so what GitHub itself does is not tested here. Nothing here uses the network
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
for spec in "${cut_wf}:gate:check-gate" "${cut_wf}:released:released" "${cut_wf}:commit:commit" "${cut_wf}:tag:tag" \
  "${release_wf}:gate:release-gate" "${release_wf}:checksum:release-checksum" "${release_wf}:draft:release-draft"; do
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

# new_case: a fresh origin at the seed commit, and a workspace holding the patch bump's artifact, in $cdir,
# which each test sets to a directory of its own.
new_case() {
  rm -rf "${cdir}"
  mkdir -p "${cdir}/ws/files/src-tauri" "${cdir}/runner"
  git clone -q --bare "$seed" "${cdir}/origin.git"
  local p
  for p in "${paths[@]}"; do cp "${bumped}/${p}" "${cdir}/ws/files/${p}"; done
}
origin() { git --git-dir="${cdir}/origin.git" "$@"; }
main_tip() { origin rev-parse refs/heads/main; }
output() { sed -n "s/^$1=//p" "${cdir}/out"; }

# run_step <script> <dir> [VAR=value...]: runs a step script in <dir>; sets rc and err.
run_step() {
  local script="$1" dir="$2"; shift 2
  : >"${cdir}/out"
  rc=0
  (cd "$dir" && env PATH="${tmp}/bin:${PATH}" FAKE_REPO="${cdir}/origin.git" FAKE_TMP="${cdir}/runner" \
    GH_TOKEN=test GITHUB_REPOSITORY=owner/margin GITHUB_OUTPUT="${cdir}/out" RUNNER_TEMP="${cdir}/runner" \
    GITHUB_SHA="$sha" "$@" bash "${tmp}/${script}.sh") >/dev/null 2>"${cdir}/err" || rc=$?
  err="$(cat "${cdir}/err")"
}
commit_step() { run_step commit "${cdir}/ws" BUMP=patch SHA="$sha" VERSION="$next" "$@"; }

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

  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "the tag step tags the release commit" '[[ "$rc" == 0 && "$(output tag)" == "v${next}" ]]'
  check "the tag is annotated and points at the release commit" \
    '[[ "$(origin cat-file -t "v${next}")" == tag && "$(origin rev-parse "v${next}^{commit}")" == "$commit" ]]'
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "a re-run of the tag step accepts its own tag" '[[ "$rc" == 0 && "$(output tag)" == "v${next}" ]]'
}

test_commit_refuses_a_main_it_did_not_make() {
  local impostor commit
  new_case
  impostor="$(origin commit-tree "${sha}^{tree}" -p "$sha" -m "chore: release v${next}")"
  origin update-ref refs/heads/main "$impostor"
  commit_step
  commit="$(output commit)"
  check "a commit on main with the release message but another tree is not reused" \
    '[[ "$rc" == 0 && -n "$commit" && "$commit" != "$impostor" && "$(origin rev-list --parents -n1 "$commit")" == "${commit} ${sha}" ]]'
  check "it is merged into the release like any other later commit" \
    '[[ "$(origin rev-list --parents -n1 "$(main_tip)")" == "$(main_tip) ${commit} ${impostor}" ]]'
}

# move_main_with <message> <perl program> <path>: makes main a child of its tip with <path> edited by
# <perl program> (or no change when the program is empty); prints the new tip.
move_main_with() {
  local index="${cdir}/move-index" tip blob tree new
  tip="$(main_tip)"
  GIT_INDEX_FILE="$index" origin read-tree "$tip"
  if [[ -n "$2" ]]; then
    blob="$(origin show "${tip}:$3" | perl -0pe "$2" | origin hash-object -w --stdin)"
    GIT_INDEX_FILE="$index" origin update-index --cacheinfo "100644,${blob},$3"
  fi
  tree="$(GIT_INDEX_FILE="$index" origin write-tree)"
  rm -f "$index"
  new="$(origin commit-tree "$tree" -p "$tip" -m "$1")"
  origin update-ref refs/heads/main "$new"
  echo "$new"
}

# merged_ok <name> <moved tip>: the commit step made the release commit on the checked commit and moved
# main to a merge of <moved tip> into it whose version files are <moved tip>'s with bump-version.sh's bump.
merged_ok() {
  local name="$1" moved="$2" commit tip want p
  commit="$(output commit)"
  tip="$(main_tip)"
  check "${name}: succeeds and hands on the release commit" '[[ "$rc" == 0 && -n "$commit" && "$tip" != "$commit" ]]'
  check "${name}: the release commit is the checked commit plus the five version files" \
    '[[ "$(origin rev-list --parents -n1 "$commit")" == "${commit} ${sha}" && "$(origin diff-tree -r --name-only --no-commit-id "$sha" "$commit" | LC_ALL=C sort)" == "$(printf "%s\n" "${paths[@]}")" ]]'
  for p in "${paths[@]}"; do
    check "${name}: the release commit's ${p} is the uploaded one" 'origin show "${commit}:${p}" | cmp -s - "${bumped}/${p}"'
  done
  check "${name}: main is a merge, first parent the release commit, second the moved main" \
    '[[ "$(origin rev-list --parents -n1 "$tip")" == "${tip} ${commit} ${moved}" ]]'
  check "${name}: the merge changes only the version files of the moved main" \
    '[[ "$(origin diff-tree -r --name-only --no-commit-id "$moved" "$tip" | LC_ALL=C sort)" == "$(printf "%s\n" "${paths[@]}")" ]]'
  want="${cdir}/want-merge"
  rm -rf "$want"
  mkdir -p "${want}/scripts"
  origin archive "$moved" | tar -x -C "$want"
  BUMP_SKIP_CARGO_CHECK=1 bash "${want}/scripts/bump-version.sh" "$next" >/dev/null
  for p in "${paths[@]}"; do
    check "${name}: the merge's ${p} is the moved main's with bump-version.sh's bump" 'origin show "${tip}:${p}" | cmp -s - "${want}/${p}"'
  done
  check "${name}: the release commit is on main's first-parent history" \
    'origin rev-list --first-parent "$tip" | grep -qx "$commit"'
}

test_current() {
  new_case
  run_step commit "${cdir}/ws" BUMP=current SHA="$sha" VERSION="$base"
  check "current makes no commit and hands on the checked commit" \
    '[[ "$rc" == 0 && "$(output commit)" == "$sha" && "$(main_tip)" == "$sha" ]]'
  run_step commit "${cdir}/ws" BUMP=current SHA="$sha" VERSION="$next"
  check "current refuses a version the files do not say" '[[ "$rc" != 0 && "$err" == *"the check job says"* ]]'
  local other
  other="$(origin commit-tree "${sha}^{tree}" -p "$sha" -m other)"
  origin update-ref refs/heads/main "$other"
  run_step commit "${cdir}/ws" BUMP=current SHA="$sha" VERSION="$base"
  check "current releases the checked commit when main moved on" \
    '[[ "$rc" == 0 && "$(output commit)" == "$sha" && "$(main_tip)" == "$other" ]]'
  origin update-ref refs/heads/main "$(origin commit-tree "${sha}^{tree}" -m unrelated)"
  run_step commit "${cdir}/ws" BUMP=current SHA="$sha" VERSION="$base"
  check "current refuses a main without the checked commit" '[[ "$rc" != 0 && "$err" == *"first-parent history"* && -z "$(output commit)" ]]'
}

test_commit_when_main_moves() {
  local moved before
  new_case
  moved="$(move_main_with "merged during the run" 's/readme/readme two/' README.md)"
  commit_step
  merged_ok "main moved before the job" "$moved"
  check "main moved before the job: the later README change stays on main" \
    '[[ "$(origin show "$(main_tip):README.md")" == "readme two" ]]'

  new_case
  # A dependency change in the lock file after dispatch: kept, and the version is set on top of it.
  move_main_with "dependency" 'my $n = 0; s/("version": ")[^"]*"/++$n == 3 ? "${1}0.0.1-moved\"" : $&/ge' package-lock.json >/dev/null
  moved="$(move_main_with "and another" "" README.md)"
  commit_step
  merged_ok "main moved twice, once in a version file" "$moved"
  check "main moved in a version file: the dependency change stays" 'origin show "$(main_tip):package-lock.json" | grep -q 0.0.1-moved'

  new_case
  moved="$(move_main_with "a version change" "s/\"version\": \"${base}\"/\"version\": \"123456.7.0\"/" package.json)"
  commit_step
  check "main's version changed after dispatch: refused, main untouched" \
    '[[ "$rc" != 0 && "$err" == *"the version changed"* && "$(main_tip)" == "$moved" && -z "$(output commit)" ]]'

  new_case
  moved="$(origin commit-tree "${sha}^{tree}" -m unrelated)"
  origin update-ref refs/heads/main "$moved"
  commit_step
  check "main without the checked commit on its first-parent history: refused, main untouched" \
    '[[ "$rc" != 0 && "$err" == *"first-parent history"* && "$(main_tip)" == "$moved" && -z "$(output commit)" ]]'

  new_case
  commit_step FAKE_MOVE_MAIN=commit
  before="$(origin rev-parse "$(main_tip)^2")"
  merged_ok "main moved while the release commit was made" "$before"
  check "main moved while the release commit was made: the other commit is merged" \
    '[[ "$(origin log -1 --format=%s "$before")" == "someone else" ]]'

  new_case
  commit_step FAKE_MOVE_MAIN=patch
  before="$(origin rev-parse "$(main_tip)^2")"
  merged_ok "main moved at the update" "$before"
  check "main moved at the update: the other commit is merged" '[[ "$(origin log -1 --format=%s "$before")" == "someone else" ]]'

  new_case
  commit_step FAKE_MOVE_MAIN=patch-always
  check "main moved at every update: refused after three tries, main not ours" \
    '[[ "$rc" != 0 && "$err" == *"could not move main"* && "$(origin log -1 --format=%s refs/heads/main)" == "someone else" && -z "$(output commit)" ]]'
}

test_rerun_after_a_merge() {
  local commit
  new_case
  move_main_with "merged during the run" 's/readme/readme two/' README.md >/dev/null
  commit_step
  commit="$(output commit)"
  move_main_with "merged after the release" 's/readme two/readme three/' README.md >/dev/null
  commit_step
  check "a re-run finds the merged release commit on main's first-parent history" \
    '[[ "$rc" == 0 && "$(output commit)" == "$commit" && "$(origin log -1 --format=%s refs/heads/main)" == "merged after the release" ]]'
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "the tag goes on the release commit, not on main's tip" \
    '[[ "$rc" == 0 && "$(origin rev-parse "v${next}^{commit}")" == "$commit" ]]'
  release_case ok "the merged release commit with main moved on" "v${next}" EVENT=workflow_call GITHUB_REF=refs/heads/main GITHUB_SHA="$sha" SHA="$commit"
  release_case fail "the merged release commit's tag with main's tip as the commit" "v${next}" EVENT=workflow_call GITHUB_REF=refs/heads/main GITHUB_SHA="$sha" SHA="$(main_tip)"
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
edit() { perl -0pi -e "$2" "${cdir}/ws/files/$1"; }

test_commit_checks_what_the_files_mean() {
  new_case
  edit package.json "s/\n  \"version\": \"${next}\",//; s/(\"dependencies\": \\{\n)/\$1    \"version\": \"${next}\",\n/"
  refused "package.json: the version moved into dependencies is refused" "package.json from the check job"
  new_case
  edit src-tauri/Cargo.toml "s/^version = \"${next}\"\n//m; s/^(\\[dependencies\\]\n)/\$1version = \"${next}\"\n/m"
  refused "Cargo.toml: the version moved under [dependencies] is refused" "Cargo.toml from the check job"
  new_case
  cp "${seed}/package-lock.json" "${cdir}/ws/files/package-lock.json"
  edit package-lock.json "my \$n = 0; s/(\"version\": \")[^\"]*\"/++\$n > 2 && \$n <= 4 ? \"\${1}${next}\\\"\" : \$&/ge"
  refused "package-lock.json: two dependency versions changed instead of the root ones is refused" "package-lock.json from the check job"
  new_case
  edit src-tauri/Cargo.lock "s/(\nname = \"(?!margin\")[^\"]*\"\nversion = \")[^\"]*\"/\${1}${next}\"/"
  refused "Cargo.lock: another crate's version changed is refused" "Cargo.lock from the check job"
  new_case
  cp "${seed}/package.json" "${cdir}/ws/files/package.json"
  refused "an unbumped file is refused" "package.json from the check job"
  new_case
  printf '\n' >>"${cdir}/ws/files/src-tauri/tauri.conf.json"
  refused "a byte added outside the version is refused" "tauri.conf.json from the check job"
}

test_commit_checks_the_artifact_files() {
  new_case
  echo x >"${cdir}/ws/files/extra.txt"
  refused "an extra file is refused" "exactly the five"
  new_case
  mkdir "${cdir}/ws/files/.git"
  echo x >"${cdir}/ws/files/.git/config"
  refused "an extra hidden file is refused" "exactly the five"
  new_case
  rm "${cdir}/ws/files/src-tauri/Cargo.lock"
  refused "a missing file is refused" "exactly the five"
  new_case
  ln -s /etc/hosts "${cdir}/ws/files/link"
  refused "a symlink is refused" "not a plain file"
}

# commit_once: a fresh case where the commit step has run; sets commit.
commit_once() {
  new_case
  commit_step
  commit="$(output commit)"
}

test_tag_refuses_a_tag_it_did_not_make() {
  local commit object
  commit_once
  origin tag "v${next}" "$sha"
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "a lightweight tag on another commit is refused and kept" \
    '[[ "$rc" != 0 && "$err" == *"check what it points at"* && "$(origin rev-parse "v${next}")" == "$sha" && -z "$(output tag)" ]]'

  commit_once
  origin tag "v${next}" "$commit"
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "a lightweight tag on the release commit is refused" '[[ "$rc" != 0 && "$err" == *"check what it points at"* && -z "$(output tag)" ]]'

  commit_once
  origin tag -a -m other "v${next}" "$sha"
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "an annotated tag on another commit is refused" '[[ "$rc" != 0 && "$err" == *"check what it points at"* && -z "$(output tag)" ]]'

  commit_once
  object="$(printf 'object %s\ntype commit\ntag v1.0.0\ntagger t <t@t> 0 +0000\n\nother\n' "$commit" | origin mktag)"
  origin update-ref "refs/tags/v${next}" "$object"
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "an annotated tag on the release commit under another name is refused" \
    '[[ "$rc" != 0 && "$err" == *"check what it points at"* && -z "$(output tag)" ]]'

  commit_once
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next" FAKE_BREAK=tag
  check "a created tag that does not point at the release commit is refused" '[[ "$rc" != 0 && "$err" == *"does not point at"* && -z "$(output tag)" ]]'
}

test_rerun_after_a_failed_tag_step() {
  local commit
  commit_once
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  commit_step
  check "the commit step on a re-run accepts the release commit and its tag" \
    '[[ "$rc" == 0 && "$(output commit)" == "$commit" && "$(main_tip)" == "$commit" ]]'
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
  check "the tag step on a re-run accepts its own tag" '[[ "$rc" == 0 && "$(output tag)" == "v${next}" ]]'

  new_case
  run_step commit "${cdir}/ws" BUMP=current VERSION="$base" SHA="$sha"
  run_step tag "${cdir}/ws" BUMP=current COMMIT="$sha" VERSION="$base"
  run_step commit "${cdir}/ws" BUMP=current VERSION="$base" SHA="$sha"
  check "current on a re-run accepts its own tag in the commit step" '[[ "$rc" == 0 && "$(output commit)" == "$sha" ]]'
  run_step tag "${cdir}/ws" BUMP=current COMMIT="$sha" VERSION="$base"
  check "current on a re-run accepts its own tag in the tag step" '[[ "$rc" == 0 && "$(output tag)" == "v${base}" ]]'
}

# alt_commit <mode> <path>: makes main a child of the seed commit whose <path> has <mode>; prints it.
alt_commit() {
  local index="${cdir}/alt-index" blob tree alt
  GIT_INDEX_FILE="$index" origin read-tree "$sha"
  blob="$(origin rev-parse "${sha}:$2")"
  GIT_INDEX_FILE="$index" origin update-index --cacheinfo "$1,${blob},$2"
  tree="$(GIT_INDEX_FILE="$index" origin write-tree)"
  alt="$(origin commit-tree "$tree" -p "$sha" -m alt)"
  origin update-ref refs/heads/main "$alt"
  echo "$alt"
}

test_commit_checks_the_checked_commit() {
  local alt
  new_case
  refused "a checked commit that is not the run's commit is refused" "this run is for" GITHUB_SHA="$(origin commit-tree "${sha}^{tree}" -m x)"
  new_case
  alt="$(alt_commit 100755 package.json)"
  commit_step SHA="$alt" GITHUB_SHA="$alt"
  check "an executable version file is refused" '[[ "$rc" != 0 && "$err" == *"package.json in ${alt} is not a regular file"* && "$(main_tip)" == "$alt" ]]'
  new_case
  alt="$(alt_commit 120000 src-tauri/Cargo.toml)"
  commit_step SHA="$alt" GITHUB_SHA="$alt"
  check "a version file that is a symlink is refused" '[[ "$rc" != 0 && "$err" == *"is not a regular file"* && "$(main_tip)" == "$alt" ]]'
}

test_commit_checks_what_the_api_returns() {
  new_case
  refused "a truncated tree listing is refused" "checked commit's tree listing is truncated" FAKE_BREAK=truncated
  new_case
  refused "a blob stored with another SHA is refused" "GitHub stored" FAKE_BREAK=blob
  new_case
  refused "a new tree with more than the five files is refused" "differs from" FAKE_BREAK=tree
  new_case
  refused "a commit without the checked commit as parent is refused" "does not have tree" FAKE_BREAK=commit
}

# released_case <want ok|fail> <name> [VAR=value...]: runs the check job's last step in ${cdir}/co.
released_case() {
  local want="$1" name="$2"; shift 2
  run_step released "${cdir}/co" SHA="$sha" "$@"
  if [[ "$want" == ok ]]; then check "released tree: ${name}" '[[ "$rc" == 0 ]]'; else check "released tree: ${name}" '[[ "$rc" != 0 ]]'; fi
}

test_released_tree() {
  local hashes p
  new_case
  git clone -q "${cdir}/origin.git" "${cdir}/co"
  released_case ok "current with nothing changed" BUMP=current HASHES=
  echo x >"${cdir}/co/src-tauri/tauri.conf.json"
  released_case fail "current with a version file changed" BUMP=current HASHES=
  git -C "${cdir}/co" checkout -q -- .
  git -C "${cdir}/co" commit -q --allow-empty -m "made by a test"
  released_case fail "current after the checks made a commit" BUMP=current HASHES=
  git -C "${cdir}/co" reset -q --hard "$sha"
  for p in "${paths[@]}"; do cp "${bumped}/${p}" "${cdir}/co/${p}"; done
  hashes="$(cd "${cdir}/co" && git hash-object --no-filters -- "${paths[@]}" | tr '\n' ' ')"
  released_case ok "a bump with the uploaded files" BUMP=patch HASHES="$hashes"
  printf '\n' >>"${cdir}/co/package.json"
  released_case fail "a bump with a version file changed after the upload" BUMP=patch HASHES="$hashes"
}

# gate_case <bump> <want version or "refused"> <name> [text]: runs cut-release's gate in a clone of origin.
gate_case() {
  # shellcheck disable=SC2034 # text is read by the check expressions
  local bump="$1" want="$2" name="$3" text="${4:-}" co="${cdir}/co"
  rm -rf "$co"
  git clone -q "${cdir}/origin.git" "$co"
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
  rm -rf "${cdir}/co"
  git clone -q "${cdir}/origin.git" "${cdir}/co"
  origin update-ref refs/heads/main "$(origin commit-tree "${sha}^{tree}" -p "$sha" -m other)"
  run_step check-gate "${cdir}/co" BUMP=major GITHUB_SHA="$sha"
  check "gate: main moved after dispatch, the dispatch commit is released" \
    '[[ "$rc" == 0 && "$(output version)" == 123457.0.0 && "$(output sha)" == "$sha" ]]'
}

# release_case <expect ok|fail> <name> <tag to check out> [VAR=value...]: runs release.yml's gate in a clone.
release_case() {
  local expect="$1" name="$2" tag="$3" co="${cdir}/co"; shift 3
  rm -rf "$co"
  git clone -q "${cdir}/origin.git" "$co"
  git -C "$co" checkout -q "$tag"
  run_step release-gate "$co" TAG="$tag" "$@"
  if [[ "$expect" == ok ]]; then check "release gate: ${name}" '[[ "$rc" == 0 ]]'; else check "release gate: ${name}" '[[ "$rc" != 0 ]]'; fi
}

test_release_gate() {
  local commit side
  new_case
  commit_step
  commit="$(output commit)"
  run_step tag "${cdir}/ws" BUMP=patch COMMIT="$commit" VERSION="$next"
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

# release_job_case: a fresh ${cdir}/job holding the downloaded artifact folder dmg/, and a gh in ${cdir}/bin
# that records `gh release create`'s arguments in ${cdir}/runner/gh-args. `gh release view` finds a release
# only while FAKE_RELEASE_EXISTS is set.
release_job_case() {
  rm -rf "${cdir}"
  mkdir -p "${cdir}/job/dmg" "${cdir}/runner" "${cdir}/bin"
  cat >"${cdir}/bin/gh" <<'GH'
#!/bin/sh
case "$1 $2" in
  "release view") [ -n "${FAKE_RELEASE_EXISTS:-}" ] ;;
  "release create") shift 2; printf '%s\n' "$@" >"${FAKE_TMP}/gh-args"; echo https://github.com/owner/margin/releases/tag/untagged-1 ;;
  *) exit 1 ;;
esac
GH
  chmod +x "${cdir}/bin/gh"
  # The release job runs on Linux, which has sha256sum; this stands in where it is missing.
  if ! command -v sha256sum >/dev/null; then
    printf '#!/bin/sh\nexec shasum -a 256 "$@"\n' >"${cdir}/bin/sha256sum"
    chmod +x "${cdir}/bin/sha256sum"
  fi
}
release_job() { run_step "$1" "${cdir}/job" PATH="${cdir}/bin:${PATH}" TAG="v${next}" "${@:2}"; }

test_release_uploads_the_checksum() {
  local name="Margin_${next}_universal.dmg" want_args
  release_job_case
  printf 'disk image' >"${cdir}/job/dmg/${name}"
  release_job release-checksum
  check "release checksum: a sha256sum line for the dmg" \
    '[[ "$rc" == 0 && "$(cat "${cdir}/job/dmg/${name}.sha256")" == "$(cd "${cdir}/job/dmg" && shasum -a 256 "$name")" ]]'
  check "release checksum: the line is <64 hex>, two spaces, the dmg name" \
    'grep -Eqx "[0-9a-f]{64}  ${name//./\\.}" "${cdir}/job/dmg/${name}.sha256"'
  release_job release-draft
  # shellcheck disable=SC2034 # want_args is read by the check expression
  want_args="$(printf '%s\n' "v${next}" "dmg/${name}" "dmg/${name}.sha256")"
  check "release draft: uploads the dmg and its .sha256" '[[ "$rc" == 0 && "$(head -n 3 "${cdir}/runner/gh-args")" == "$want_args" ]]'
  check "release draft: as a draft" 'grep -qx -- --draft "${cdir}/runner/gh-args"'
  check "release draft: hands on the draft's URL" '[[ "$(output url)" == https://github.com/owner/margin/releases/tag/untagged-1 ]]'
  rm "${cdir}/runner/gh-args"
  release_job release-draft FAKE_RELEASE_EXISTS=1
  check "release draft: refused when a release exists" '[[ "$rc" != 0 && "$err" == *"already exists"* && ! -e "${cdir}/runner/gh-args" ]]'

  release_job_case
  release_job release-checksum
  check "release checksum: no dmg is refused" '[[ "$rc" != 0 && "$err" == *"expected only dmg/${name}"* ]]'
  printf 'x' >"${cdir}/job/dmg/Margin_${base}_universal.dmg"
  release_job release-checksum
  check "release checksum: a dmg for another version is refused" '[[ "$rc" != 0 && ! -e "${cdir}/job/dmg/Margin_${base}_universal.dmg.sha256" ]]'
  printf 'x' >"${cdir}/job/dmg/${name}"
  release_job release-checksum
  check "release checksum: a second dmg is refused" '[[ "$rc" != 0 && ! -e "${cdir}/job/dmg/${name}.sha256" ]]'
}

# Runs every test, or only the ones named as arguments, all at once: each in its own directory, each
# reporting its counts in a file.
tests=(test_commit_bumps_main test_commit_refuses_a_main_it_did_not_make test_current test_commit_when_main_moves test_rerun_after_a_merge
  test_commit_recomputes_the_version test_commit_checks_what_the_files_mean test_commit_checks_the_artifact_files
  test_commit_checks_the_checked_commit test_commit_checks_what_the_api_returns test_tag_refuses_a_tag_it_did_not_make
  test_rerun_after_a_failed_tag_step test_released_tree test_gate test_release_gate test_release_uploads_the_checksum)
[[ $# -eq 0 ]] || tests=("$@")
for t in "${tests[@]}"; do
  (cdir="${tmp}/${t}"; "$t"; echo "${passed} ${failed}" >"${tmp}/${t}.count") 2>"${tmp}/${t}.log" &
done
wait
for t in "${tests[@]}"; do
  cat "${tmp}/${t}.log" >&2
  if [[ -s "${tmp}/${t}.count" ]]; then
    read -r p f <"${tmp}/${t}.count"
    passed=$((passed + p)); failed=$((failed + f))
  else
    fail "${t} stopped before it finished"
  fi
done

echo "cut release step tests: ${passed} passed, ${failed} failed"
[[ "$failed" -eq 0 ]]
