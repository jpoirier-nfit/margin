# Maintaining Margin

A guide for whoever maintains this repository, human or agent. It points into the code and into
[CLAUDE.md](../CLAUDE.md), which holds the detailed rules; read both before a change. Role prompts for a team
of agents are in [AGENT-PROMPTS.md](AGENT-PROMPTS.md). Plan and phase status are in [PLAN.md](PLAN.md). The convention
for a local page an AI agent serves for the owner is in [AGENT-SERVICES.md](AGENT-SERVICES.md).

Status as of 2026-12-18 (version 0.2.1 on `main`).

## 1. What Margin is, and what must never break

Margin is a macOS review app (Tauri 2, Rust backend, React 19 + TypeScript frontend). It shows a folder's
files, what changed in them, and git comparisons, so an owner can review what an AI or anyone else did. It is
not a code editor.

These invariants hold on `main`. A change that weakens one is a P1 (see section 4) unless the owner asked for
it in writing.

| invariant | where it is enforced | where it is tested |
|---|---|---|
| Read-only by default: only `notes_ops.rs` (notes) and `file_ops.rs` (tree operations the owner starts) write user files. `git_ops::fetch` updates remote-tracking refs only. `release_update.rs` writes only the app bundle, its staging folders, the state dir and a download folder under the user's Caches dir, never a reviewed tree. | `src-tauri/src/notes_ops.rs`, `src-tauri/src/file_ops.rs`, `file_ops::OPEN_ROOTS` (`register_root`) | unit tests in both modules |
| The Claude bridge has no write capability. It never reaches `file_ops`, takes only `is_note_path` from `notes_ops`, and its tool list is pinned. | `bridge.rs` `tool_definitions`, `call_tool` | `tools_list_is_the_pinned_list_with_descriptions_schemas_and_display_marks`, `a_session_of_every_call_changes_nothing_but_the_activity_record_and_the_show_file_events` |
| The bridge token is never printed, logged or sent to the UI. | `bridge::Config` (Debug hides it), `bridge.json` written 0600 by `write_config` | `config_debug_output_hides_the_token`, `no_payload_the_ui_gets_carries_the_token`, `config_file_is_0600_even_over_a_leftover_temp_file_or_symlink` |
| Every git process runs through `git_ops::Git`, which applies `repo_guard` so a repository's own config cannot run a program. | `git_ops.rs` (`impl Git`, `repo_guard`) | `no_repository_config_vector_runs_a_program`, `repo_guard_*` |
| The release updater downloads only from `jpoirier-nfit/margin`, follows redirects only to GitHub hosts, sends no credentials, and verifies the `.sha256` before mounting. | `release_update::REPO`, `API_URL`, `check_url`, `check_redirect`, `parse_checksum` | `release_update.rs` tests (fakes and temp folders) |
| Network use is limited to fetch (and sign-in test), the bridge on 127.0.0.1, the updater, and the web pane probe (a TCP connect to a loopback port). | see CLAUDE.md "Network" | per module |
| Web panes get no IPC, never the bridge token, and show only http(s) on 127.0.0.1 or localhost. `checkWebUrl` is the single validator, mirrored in Rust; frames navigate only where it allows, never to `asset:`. A refused `http:`/`https:` link to a non-loopback host is offered in the pane's notice; it opens in the default browser only when the owner presses that button (`blockedLinkToOpen`), never by itself. | `src/lib/webUrl.ts`, `web_pane::check_url`, `may_navigate` in `lib.rs`, `WEB_FRAME_SANDBOX` in `panes/WebPane.tsx`, the CSP `frame-src` | `webUrl.test.ts` and `check_url_agrees_with_the_frontend_on_every_shared_case` (shared `webUrlCases.json`), `frames_may_go_only_to_the_app_or_an_allowed_web_pane_address`, `no_frame_goes_to_the_asset_protocol_and_the_pdf_frame_only_to_its_own_host`, `the_main_frame_shows_only_the_app_and_goes_back_to_it`, `the_main_frame_goes_back_to_the_app_from_anywhere_else`, `no_capability_reaches_a_web_page_and_there_is_no_global_tauri`, `the_app_frames_only_its_pdf_scheme_and_the_two_loopback_hosts_and_no_page_frames_the_app`, `frameGuard.test.ts`, `frameGuard.load.test.ts`, `WebPane.test.tsx` |
| The window loads from disk only previewed media through the asset protocol (scope empty, one file at a time, media types only) and previewed PDFs through `margin-pdf:`, sent as `application/pdf` after a `%PDF-` check of the bytes sent; never the state folder. | `preview.rs`, `allow_media` and `allow_pdf` in `lib.rs`, `assetProtocol.scope` in `tauri.conf.json`, `lib/previewAccess.ts` | `preview::tests`, `ViewerPane.access.test.tsx` |
| A Markdown link opens a file only through `openFile`, after the path is inside the open folder as written and once canonical; only `http:` and `https:` to a host other than `localhost`/`*.localhost` leave the app, through `openUrl`, and only they render an `href`. | `followLink.ts` `openLinkedFile`, `mdLinks.ts` `resolveLink` | `followLink.test.ts`, `mdLinks.test.ts`, `MarkdownView.test.tsx` |
| No personal data, secrets, tokens, real paths or internal company names in this public repo, including test fixtures and screenshot data (`src/screenshot/fake.ts` is fictional by design). | review | review (section 4 checklist) |

## 2. Map of the code

### Backend, `src-tauri/src/`

| module | owns |
|---|---|
| `lib.rs` | every Tauri command, the fs watcher (`watch_root`, `is_noise`), search cancellation tickets, navigation guard, updater status commands |
| `fs_ops.rs` | read-only filesystem queries: list, stat, recent files, text and hex reads |
| `git_ops.rs` | git info, compare, diff, fetch, repo scan, `fingerprint`; the `Git` runner and `repo_guard` |
| `git_auth.rs` | sign-in routes for a fetch that needs a login, approved hosts, the scoped credential helper |
| `fetch_error.rs` | classifies a failed fetch and redacts credentials from URLs |
| `search_ops.rs` | fuzzy name search and content search |
| `hidden.rs` | the hide-system-files matcher (display only); the files tree reads its `hidden` flag through `src/lib/treeFilter.ts` |
| `notes_ops.rs` | write path 1: create folder, create note, save note |
| `file_ops.rs` | write path 2: move, copy, duplicate, rename, new folder/file, Trash, put back, `OpenRoots` |
| `bridge.rs` | the local MCP server: auth, tools, `bridge.json`, the activity record |
| `pane_control.rs` | the pane tools for the AI's own split pane: argument checks, the AI-pane check, the 600-a-minute pane budget, the `bridge-pane` / `bridge_pane_reply` round trip, pane models, fingerprints and `stale`, `margin_pane_read`, `margin_pane_snapshot` (checks and result) |
| `pane_snapshot.rs` | macOS only: `margin_pane_snapshot`'s image, a WebKit snapshot of Margin's own web view cut to the box the UI reports for the pane (the AI's split pane, or any visible pane by id through `lib/panelPicture.ts`), as PNG; no Screen Recording permission |
| `release_update.rs` | release check and install logic behind the `Net` and `Tools` traits |
| `release_sys.rs` | the real HTTPS client and system tools (`hdiutil`, `ditto`, `codesign`, `xattr`) |
| `preview.rs` | the asset scope for previewed media and the `margin-pdf:` handler |
| `web_pane.rs` | the web pane address rule (`check_url`) and the server probe |
| `web_gesture.rs` | right-button drags over a web pane's page, from a local AppKit event monitor (macOS only) |
| `swipe.rs` | when two fingers touch, move on and leave the trackpad, from a local AppKit event monitor (macOS only) |
| `main.rs` | entry point, calls `lib::run` |

### Frontend, `src/`

| area | files |
|---|---|
| app shell and toolbar | `App.tsx`, `main.tsx`, `ToolbarExtras.tsx`, `SettingsMenu.tsx`, `SettingRows.tsx`, `KeybindsSettings.tsx`, `UpdateBar.tsx`, `ConnectClaude.tsx`, `AiPresence.tsx` |
| Files views: root box, options menu, "+" menu, Cmd-T and Cmd-O | `ViewMenus.tsx`, `lib/viewMenus.ts`, `lib/menuNav.ts`, tab titles in `lib/treePanes.ts` (`treePaneTitles`) |
| panes (one dockview panel each) | `panes/TreePane.tsx`, `ViewerPane.tsx`, `RecentPane.tsx`, `ChangesPane.tsx`, `GitPane.tsx`, `DiffView.tsx`, `NoteEditor.tsx`, `MarkdownView.tsx` |
| Markdown links and headings | `lib/mdLinks.ts` (pure resolver), `lib/headings.ts` (slugs, heading ids, scroll), `lib/followLink.ts` (root checks, then `openFile`) |
| find in the preview (Cmd-F) | `panes/FindBar.tsx`, `lib/findText.ts` (text index, matches, CSS highlights, scrolling); source and rendered Markdown only |
| swipes over a pane that shows a file | `lib/swipe.ts` (reads the touches `swipe.rs` reports), `lib/swipePanes.ts` (what they do in the preview and in a split pane), `panes/SwipeLabel.tsx`, `fileTowards` in `lib/store.ts` |
| layout | `lib/dock.ts`, `lib/dockLayout.ts`, `lib/panes.ts`, `lib/treePanes.ts`, `PaneActions.tsx` |
| state | `lib/store.ts` (app store), `lib/gitStore.ts`, `lib/fileOpsStore.ts`, `lib/settingsStore.ts`, `lib/hiddenStore.ts`; `lib/persisted.ts` validates every saved key |
| tabs | `ViewerTabs.tsx`, `lib/tabs.ts`, `lib/closeTab.ts`, `lib/closedTabs.ts` and `lib/reopenTab.ts` (Cmd-Shift-T), `PinBar.tsx` |
| bridge and AI presence | `lib/bridge.ts`, `lib/presence.ts`, `AiPresence.tsx`; files opened in the background: `lib/waiting.ts` (in memory), `WaitingMenu.tsx` |
| AI pane control | `lib/paneControl.ts` (pure reducer: apply, caps, clamping, reload drops, report), `lib/paneControlStore.ts` (models in memory, `handlePaneRequest`, reports), `panes/PaneOverlay.tsx` (measuring hook, layout, SVG), `lib/markdownHighlights.ts` (highlights on rendered Markdown blocks, drawn by `[data-ai-hl]` in `styles.css`), wired in `panes/SplitPane.tsx` and `lib/bridge.ts` |
| file operations | `lib/fileOps.ts`, `lib/fileOpsStore.ts`, `lib/treeSelection.ts`, `lib/treeMenu.ts`, `lib/conflicts.ts`, `FileOpsUI.tsx` |
| hidden files | `lib/hidden.ts`, `lib/hiddenStore.ts`, `HiddenMenu.tsx`, `lib/treeFilter.ts` (what the files tree draws) |
| Tauri command wrappers | `lib/api.ts` (every command, typed) |
| web panes | `panes/WebPane.tsx`, `WebPaneSettings.tsx`, `lib/webUrl.ts`, `lib/webUrlCases.json`, `lib/webBookmarks.ts`, `lib/webPanes.ts`, `lib/webHistory.ts`, `lib/webGesture.ts`; guide in [WEB-PANES.md](WEB-PANES.md) |
| screenshots | `src/screenshot/` (fake project), `scripts/screenshot.sh` |

### What to read first for a common change

| change | read, in order |
|---|---|
| add or change a bridge tool | section 1 table; `bridge.rs` `handle`, `tool_definitions`, `call_tool`, `confine`; the pin test `tools_list_is_the_pinned_list_with_descriptions_schemas_and_display_marks` (`PINNED_TOOLS`, `PINNED_USE`); `instructions()`, which must name the tool; `lib/bridge.ts` if the UI reacts. A tool that writes is out of scope without the owner. |
| change a pane tool | CLAUDE.md "AI pane control"; `pane_control.rs` (`plan`, `parse_*`, `owned_pane`, `call`, `read`, `tool_definitions`) and its tests; `lib/paneControl.ts` (`applyOps`, `reload`, `paneReport`) and its tests; the pin in `bridge.rs` (`PINNED_TOOLS`, `PINNED_USE`, `PANE_DRIVE_TOOLS`) and the pane paragraph of `instructions()`. An operation's fields are named the same in the Rust `PaneOp` (camelCase on the event) and the TS `PaneOp`; a report's in `PaneModel` and `paneReport` |
| add a pane | `lib/panes.ts` (ids, layout repair), `lib/dock.ts` (View menu), an existing pane such as `panes/RecentPane.tsx`; panes share state through stores, never directly |
| add a filesystem or git query | CLAUDE.md "Rules": `fs_ops.rs` or `git_ops.rs` (through `Git`) with a test, a thin `async` command in `lib.rs`, a wrapper in `lib/api.ts` |
| change what a web pane may show or do | section 1 table; CLAUDE.md "Web panes get no IPC"; `lib/webUrl.ts` with `webUrlCases.json` and `web_pane.rs` together; `WEB_FRAME_SANDBOX`; [WEB-PANES.md](WEB-PANES.md). Widening the allowlist or the sandbox needs the owner. |
| add a persisted setting | CLAUDE.md "Persisted state"; `lib/persisted.ts` and its tests; a reshape needs a new key version |
| change the updater | CLAUDE.md "Network" and "Running and shipping"; `release_update.rs` (logic, tested with fakes), `release_sys.rs` (real tools, ignored tests), `UpdateBar.tsx`, `lib/releaseUpdate.ts`; the AI's `margin_check_for_updates` (`bridge.rs` `Display::CheckUpdate`, `lib/updateRequest.ts`, `aiMayCheck`) only starts the button's check and must never reach `install_release` |
| change the release | CLAUDE.md "Releasing"; `.github/workflows/cut-release.yml`, `release.yml`, `scripts/release-lib.sh`, `scripts/bump-version.sh`, and the step tests `scripts/test-cut-release.sh` |

## 3. Build, run and check

### Prerequisites

| tool | version used by CI |
|---|---|
| macOS with Xcode command line tools | self-hosted macOS ARM64 runner |
| Rust (with clippy) | 1.100.1, edition 2024 |
| Node.js and npm | 24 |
| [Task](https://taskfile.dev) | any v3 |
| Google Chrome | only for `task screenshot` |

First run in a fresh checkout or worktree: `npm ci`. Cargo fetches crates on the first build.

### Task targets

| target | what it does |
|---|---|
| `task dev` | the app with hot reload; frontend edits show in about a second, Rust edits recompile and relaunch (30 to 90 s) |
| `task lint` | `npm run typecheck`, `cargo clippy --all-targets -- -D warnings` |
| `task test` | `npm test` (vitest) and `cargo test` |
| `task test:scripts` | `scripts/test-release-lib.sh` and `scripts/test-cut-release.sh` (temporary git repos and a fake GitHub API, `scripts/test-fake-gh.py`) |
| `task check` | `lint`, then `test`, then `test:scripts`; the gate for every change |
| `task build` | release build of `Margin.app` |
| `task bump-version -- X.Y.Z` | sets all five version files, no commit |
| `task screenshot` | renders `docs/screenshot.png` from the fake project |
| `task install`, `task agent:install`, `task agent:uninstall`, `task agent:status`, `task rollback` | the local-checkout updater on the owner's machine; run only when the owner asks |
| `task clean` | removes `dist`, `dist-screenshot`, `src-tauri/target` |

Timing: `task test:scripts` takes about 2 to 3 minutes (100 and 83 cases). A fresh worktree also pays for
`npm ci` and a cold Rust build before `lint` and `test`.

### Pull request checks

`.github/workflows/pr-checks.yml` runs when a pull request is opened or reopened and on every push to its
branch. It is minimal and read-only, with no secrets: `npm ci`, `npm run typecheck`, `npm test`,
`scripts/test-release-lib.sh` and `scripts/test-cut-release.sh` always;
`cargo test --locked` only when the pull request changes a file under `src-tauri/` or that workflow; and,
when it changes the app's code or build config (`src/`, `public/`, `src-tauri/`, `index.html`, the npm
manifests, Vite or TypeScript config, `scripts/start-test.sh`) or that workflow, the `app` job builds a debug
`Margin-dev.app` (product name and identifier from `src-tauri/tauri.dev-app.conf.json`) and runs the
release's start test on it with `scripts/start-test.sh`: running after 30 seconds, then stopped, with a
temporary HOME so an installed Margin's state is never read or written. It does not run clippy;
`task check` stays the gate for every change.

Runners come from the repository variable `MARGIN_RUNNER` (Settings > Secrets and variables > Actions >
Variables), the label of a self-hosted runner. Set: `node`, `changes`, `rust` and `app` in `pr-checks.yml` use it
for pull requests from a branch in this repository that Dependabot did not open; a pull request whose head
branch is in a fork (or a fork since deleted), and every Dependabot pull request, always runs on GitHub-hosted
(`macos-15`, `ubuntu-24.04`); `check` and `summary` in `cut-release.yml` and `build` in `release.yml` use it.
Unset: every job runs where it did before (`check` and `build` on `[self-hosted, macOS, ARM64]`). `tag` in
`cut-release.yml` and `release` in `release.yml` always stay on `ubuntu-24.04`: they hold a write token,
which stays off the machine that ran project code.

Ignored Rust tests (`cargo test -- --ignored`) touch the real Trash, run `hdiutil`/`ditto`/`codesign`, or
read the public GitHub API. They are not part of `task check`; run them only when changing those paths.

## 4. Roles and the work loop

A team of agents maintains this repo under a manager. Prompts for each role are in
[AGENT-PROMPTS.md](AGENT-PROMPTS.md).

| role | does | never does |
|---|---|---|
| manager | scopes the work, writes the brief, picks the branch name, hires the other roles, tracks verified vs reasoned, asks the owner to merge | merges, unless the owner delegated merging of that PR in writing; publishes a release; runs Cut release |
| programmer | works on one branch in an isolated git worktree, tests first, atomic commits, runs `task check`, pushes its branch when asked | merges into `main` (local or remote), uses the `ship-change` skill, pushes to `main`, force-pushes, edits outside the brief |
| adversarial reviewer | reviews independently of the author, reports P1/P2/P3 with evidence, mutation-tests the tests, blocks on any P1 or P2 | merges, fixes code itself, accepts "it should work" as evidence |
| PR creator | checks identity and trailers, pushes, opens the PR with a short body scaled to the diff, states what is not verified | merges, uses the `ship-change` skill, lists changed files |

The programmer, reviewer and PR creator never merge. The `ship-change` skill in `.claude/skills/` merges
into local `main` and is for the owner's own sessions only. All roles leave the live app alone: the bridge
is exercised through `handle` in unit tests or a scratch instance on an ephemeral port in a temp dir, never
through the owner's `bridge.json` or the running app's port, and `task install`, `task agent:*`,
`task rollback` and ignored tests that touch the real app run only when a brief says so.

### The loop

1. Manager writes the brief: the job, why, guardrails (files in and out of scope), done means.
2. Programmer branches from `origin/main` in a worktree
   (`git -C <repo> fetch origin && git -C <repo> worktree add <abs-path> -b <branch> origin/main`), checks the
   commit identity (section 6), writes failing tests, makes them pass, commits.
3. Reviewer checks out the commit in its own worktree (`git -C <repo> worktree add --detach <abs-path> <sha>`)
   and reviews the diff against `origin/main`. Any P1 or P2 goes back to the programmer.
4. Programmer fixes, with a test that fails before the fix. Reviewer runs a closure review.
5. Repeat 3 and 4 until the closure review is clean (no open P1 or P2).
6. Programmer merges `origin/main` into the branch and reruns `task check`.
7. PR creator checks identity and trailers, pushes (section 6) and opens the PR. The manager reports to the
   owner, who merges.

### Severity

| level | meaning | blocks merge |
|---|---|---|
| P1 | breaks a section 1 invariant, loses or corrupts user data, leaks a token or personal data, lets untrusted input run code, or lets a workflow writer job run project code | yes |
| P2 | a reproducible bug a user can hit, a guard with no test, a test a mutation survives, a refusal path that leaves partial state, docs that state behaviour the code does not have | yes |
| P3 | wording, naming, a narrow edge case with no harm, a follow-up worth filing | no; list it in the PR or file it |

### A good finding

Each finding carries all four:

- **where**: `file:line` on the reviewed commit
- **scenario**: the input or sequence that triggers it
- **evidence**: a command, test or output that shows it, or the exact code path read (say which)
- **smallest fix**: the least change that closes it, and the test that should fail before it

Every P1 and P2 carries a reproducing command or a failing test. Every report, clean or not, also has a
"checked and sound" list (each checklist area the diff touches, with the evidence that it holds), a "not
checked / assumptions" list, and mutation results as killed/total (0/0 when the diff adds no guard). A PASS
that does not say why each touched area holds is not a review.

"Closure" means the reviewer re-ran the evidence for every P1 and P2 on the fixed commit, saw each one
closed by a test that fails without the fix, and found nothing new at P1 or P2 in the fix commits.

### Mutation testing

For every guard the change adds (a refusal, a bound, an auth check), break it on purpose in a scratch copy
(delete the check, flip the comparison, change the constant) and run the relevant tests. A mutant that
survives means the test does not cover the guard: that is a P2. Report killed/total. Never commit a mutant;
work in a throwaway worktree or revert the scratch edit.

### Repo-specific review checklist

Bridge (`bridge.rs`):

- [ ] `handle` keeps the order Host, then Origin, then token (`constant_time_eq`), then path `/mcp`, then
      method `POST`, then `seen` (the activity record), then parse. Nothing is recorded or parsed before auth.
- [ ] Every path argument goes through `confine`: canonicalized, inside the root, `.git` refused, symlink
      escapes refused.
- [ ] No tool writes. Any change to `tool_definitions` updates the pin test deliberately, and the
      every-call test still shows nothing but the activity record and show-file events moved.
- [ ] A new, renamed or removed tool is reflected in `instructions()` (what the AI is told on `initialize`, and what
      Settings copies as the agent prompt), and its description opens with when to use it (`PINNED_USE`).
      `the_instructions_name_every_tool_and_no_other` fails until both match.
- [ ] Every command the frontend invokes is a string literal registered in `generate_handler!` in `lib.rs`;
      `every_command_the_frontend_invokes_is_registered` reads every non-test `.ts`/`.tsx` file under `src/`.
- [ ] The token appears in no response, log, error, event payload or Debug output.
- [ ] A pane tool drives only a split pane the AI opened (`owned_pane`, and `isAiPane` in the UI), never writes, and
      counts against the pane budget, not the display one; every new argument has a refusal test.
- [ ] `margin_pane_snapshot` with `pane` only looks: it is refused with the setting `aiPanels` off, in the backend
      (`panel_snapshot`) and again in the UI (`panelReply`), and while a dialog is open.

Write paths (`notes_ops.rs`, `file_ops.rs`):

- [ ] No third module writes into a reviewed tree. Search the diff for `fs::write`, `File::create`,
      `OpenOptions`, `rename`, `remove_`.
- [ ] Operations run only in a root in `OPEN_ROOTS`, never home, above it, `/` or a system folder.
- [ ] Nothing is deleted permanently; renames stay `RENAME_EXCL`; partial multi-item failures put items back.

Web panes:

- [ ] `checkWebUrl` and `web_pane::check_url` change together, and a new case goes in `webUrlCases.json`.
- [ ] The frame's sandbox gains no `allow-top-navigation*`, `allow-popups*`, `allow-downloads` or `allow-modals`; no
      capability names a remote URL; `withGlobalTauri` stays off; `frame-src` stays `margin-pdf:` and the loopback hosts.
- [ ] The PDF preview frames `margin-pdf:` only inside `pdfWrapper`, whose policy stays first and `frame-src
      margin-pdf://localhost` with no script: the PDF frame has no sandbox attribute, so that policy is what stops a link in the PDF.
- [ ] The navigation guard refuses every `asset:` URL, the asset scope stays empty in `tauri.conf.json`, and
      `frameGuard` stays the first import in `main.tsx`.
- [ ] Every frame `src` comes from `resolveWebPane`, which checks the address again.

Git:

- [ ] Every new git invocation is a `Git` method; no bare `Command::new("git")` outside tests.

Updater (`release_update.rs`, `release_sys.rs`):

- [ ] URLs come from the pinned template; hosts and redirects stay on the allow-lists in `check_url` and
      `check_redirect`; https only, default port, no user info, at most 5 redirects.
- [ ] No token, cookie or proxy is sent. Size caps stay (1 MiB API answer, 500 MiB .dmg).
- [ ] The checksum is verified before mounting; the bundle id and version are checked; a failure leaves the
      running app as it was. The trust model is integrity, not authenticity: the docs must not claim more.

Workflows (`.github/workflows/`):

- [ ] Jobs that run project code (`check`, `build`, and `node`, `changes`, `rust`, `app` in `pr-checks.yml`) have `contents: read` and check out with
      `persist-credentials: false`.
- [ ] The jobs with write access (`tag` in `cut-release.yml`, `release` in `release.yml`) run no project
      code: no `npm`, `cargo`, build script or repo script. The `tag` job rebuilds the version files from
      trusted git blobs and requires the artifact to match byte for byte; it does not trust the artifact.
- [ ] Actions stay pinned to full commit SHAs. Inputs reach shell only through `env:`, never `${{ }}` inside `run:`.
- [ ] A workflow change comes with step tests in `scripts/test-cut-release.sh`.

Docs:

- [ ] CLAUDE.md, README.md and PLAN.md describe what the code does on this commit, in the present tense.

## 5. Release process

Full detail, including recovery after a failed run, is in CLAUDE.md "Releasing".

### Runbook

1. Work is merged to `main` (owner only).
2. Owner runs **Cut release** in the Actions tab on `main` and picks a bump:
   - `major`, `minor` or `patch` (default): bumps the five version files, commits `chore: release vX.Y.Z` to
     `main` as `github-actions[bot]`, and tags that commit;
   - `current`: makes no commit and tags the checked commit with the version the files already say. A bump
     is refused while the files say an untagged version greater than every tag; release it with `current`.
3. `check` (read-only) validates the version, bumps the files, uploads them, then runs the script tests,
   typecheck, frontend tests, clippy and Rust tests on that tree.
4. `tag` (writer, no project code) rebuilds the files from trusted blobs, requires the artifact to match,
   fast-forwards `main` through the API and creates the annotated tag. The release is `main` as it was when
   the run was dispatched: if `main` moved on meanwhile, the tag still goes on the release commit on top of
   the dispatched commit, and `main` is fast-forwarded to `chore: join release vX.Y.Z with main` (first parent
   the release commit, second the newer `main`), so later merges stay on `main` for the next release. This is
   refused, with `main` unchanged, if a version file changed on `main` since dispatch or `main` no longer
   contains the dispatched commit. `current` tags the dispatched commit whatever merged since.
5. `release.yml` builds the universal `Margin.app` and .dmg, starts the built app with `scripts/start-test.sh`
   (a temporary HOME, so the runner's installed Margin is untouched) and requires it to be running after 30
   seconds (then stops it), and only then puts the .dmg and its `.sha256` into a **draft** Release. An app
   that exits at start fails the build job and no draft is made. `scripts/test-start-test.sh` tests the
   start script on fake bundles. The draft's notes come from `scripts/release-notes.mjs`, which the build job
   runs on the git history since the last release tag: "Added" from `feat:` titles, "Fixed" from `fix:` titles,
   then every pull request. A pull request title is what the owner reads there, so write it in plain words.
6. Owner reviews and **publishes** the draft. The in-app updater sees published releases only.

### What is proven and what is not

| step | status | evidence |
|---|---|---|
| Cut release with `current` (no commit, tag on the checked commit) | proven | v0.2.0, run 50223425105 |
| Cut release with `patch` (bot commit on `main`, tag, draft) | proven | v0.2.1 on `chore: release v0.2.1`, run 50311329692 |
| Universal .dmg and `.sha256` built in CI and published | proven | release v0.2.1 assets |
| Release build starts the app and checks it is up after 30 seconds | not verified | added in F-0252; no run on GitHub yet |
| Pull request checks (`pr-checks.yml`) | not verified | added in F-0252; no run on GitHub yet |
| In-app update end to end (Check for update, Install, restart) | not verified | needs a published release newer than the installed copy |
| App Management on `/Applications`: whether macOS allows the swap of an ad hoc signed app; on refusal the message names System Settings > Privacy & Security > App Management | not verified | PR #4 |
| Rollback by hand from `~/Library/Application Support/Margin/previous/Margin.app` | not verified | depends on a completed in-app update |

The unverified rows are owner tasks on a real install. Report each result in an issue or the next PR.

### Limits

- The bump commit is a direct push to `main`. It works only while `main` has no branch protection or
  ruleset requiring pull requests. Adding such protection breaks Cut release.
- Anyone with write access can run Cut release; there is no second approval.
- Releases are ad hoc signed, not notarized. The checksum proves a whole download, not who made it.

## 6. Conventions

- Branch names: `<type>/NO-JIRA-<short-desc>` (`feat/`, `fix/`, `docs/`, `ci/`, `perf/`, `test/`, `chore/`).
- Conventional commits: `feat:`, `fix:`, `docs:`, `ci:`, `test:`, `perf:`, `refactor:`, `chore:`, `style:`.
  Subject in the present tense, saying what the change does.
- Commit identity: public commits use only `jpoirier-nfit` and
  `113477370+jpoirier-nfit@users.noreply.github.com`. A machine's global git identity may be a private
  address, so before the first commit in any clone or worktree run `git -C <worktree> config user.name` and
  `git -C <worktree> config user.email`, and set the noreply values locally if they differ. Before opening a
  PR, `git -C <worktree> log origin/main..HEAD --format='%ae %ce'` must show only the noreply address.
- Every agent commit ends with a `Co-Authored-By:` trailer naming the model that actually wrote it. Inspect
  them before pushing:
  `git -C <worktree> log origin/main..HEAD --format='%h %(trailers:key=Co-Authored-By,valueonly)'`.
- One logical change per PR. Atomic commits: each builds and passes `task check`.
- Merge `origin/main` into the branch before opening the PR and rerun `task check`.
- Push with an explicit refspec: `git -C <worktree> push -u origin "<branch>:refs/heads/<branch>"`. Never a
  bare push, never `--force`. A rejected push or an authentication or access error stops the work: report it
  to the manager and do not change credential methods.
- PR body: a few sentences scaled to the diff; what changed, why, how to test, and an explicit
  "not verified" line. No list of changed files. Link runs and issues rather than quoting them.
- Never force-push. Never push to `main` by hand. Never rewrite published history.
- The repository deletes head branches on merge. With stacked PRs, merging the parent deletes its branch and
  GitHub retargets open children to the parent's base; deleting a parent branch whose PR was not merged
  closes the children instead. Merge stacks bottom up, then merge `origin/main` into each child and rerun
  `task check`: the child still carries the parent's commits. Rebase nothing that is published.
- Docs describe the present: no "used to", "now", "new" or history narration. Rationale goes in the commit
  message or PR.
- No emoji in docs or logs.

## 7. Testing standards

- Tests first: write the failing test, then the fix. A bug fix ships with a test that fails without it.
- Every new guard gets a mutation check (section 4) and the PR says killed/total.
- Unit tests over fakes: `release_update` uses `Net` and `Tools` fakes, the bridge uses `handle` without a
  socket, `fileOpsStore` uses a fake `invoke`. Real-socket and real-tool tests are few and marked.
- Flakiness: verify with one run. If a test looks flaky, read every test that binds a port, spawns a thread
  or process, or sleeps, and fix the cause; do not loop the suite many times to prove it.
- Words in PR text and reports:
  - **verified**: a command ran on this commit and its output showed the claim (name the command).
  - **reasoned**: read from code or docs, not run. Say "reasoned", and say what would verify it.
  - **not verified**: anything needing a live window, a real install, a real release or a GitHub run.
  Every PR states which claims are which. "Should work" is not a claim.

## 8. Known gaps and backlog

Evidence is a PR, a commit or a file on `main`; local branches and owner-only items are marked as such.
"Reasoned" items are read from code, not reproduced.

### Deferred hardening and bugs

| item | evidence |
|---|---|
| Bridge spawns one thread per connection with no cap, and reads up to 1 MiB of body before the Host/Origin/token checks run (reasoned: a local process can open many connections) | `src-tauri/src/bridge.rs` `serve` (`std::thread::spawn`, `MAX_BODY_BYTES` read before `handle`) |
| Name search has no cancellation; content search is cancelled by a ticket | `src-tauri/src/lib.rs` `search_names` vs `search_contents` (`CONTENT_SEARCH`) |
| Files panes other than the active one can show a stale tree while Margin has focus: one fs watcher serves one root at a time (reasoned). Regaining window focus relists every pane, so a change made in Finder shows on return. A shown file does not depend on the watcher: `useFileRev` in `src/lib/fileRev.ts` also checks it every 500 ms | `src-tauri/src/lib.rs` `watch_root` (single `WatchState`); `src/lib/store.ts` `refreshTreeOnFocus` |
| In a linked worktree or submodule, HEAD and refs live outside the watched root, so a branch move there triggers no refresh (reasoned) | `src-tauri/src/lib.rs` `is_noise`, `watch_root`; `git_ops::fingerprint` reads the right dirs but only when polled |
| `.git/index` changes are filtered as noise, so a staging-only change does not refresh the git panes | `src-tauri/src/lib.rs` `is_noise` and its test asserting `/.git/index` is noise |
| An intermittent cargo test failure is unexplained. The test helper `free_port` picks ports below the ephemeral range to avoid the most likely race; whether that is the cause is unproven | commit `b906d8b`, `bridge.rs` test helper `free_port` |
| Mutants that sit inside a React effect survive, because server-rendered tests never run effects; killing them needs a DOM test dependency. Two are in the AI presence work; one is the files tree's child rows: a folder's children load in an effect, so no test draws them, and drawing them without `TreeRows` (no hidden-file filter) passes | PR #5; `src/panes/TreePane.tsx` `Node` |
| The same holds for Markdown links: removing the `PendingHeading` effect in `MarkdownView.tsx` (a heading in another file), passing no `path` from `TextBody` in `ViewerPane.tsx` or from the preview in `NoteEditor.tsx`, the `dropLinkRequests` effect in `TextBody` (`ViewerPane.tsx`) and the `restoresScroll` call in `useTabScroll` survive the tests | `src/panes/MarkdownView.tsx`, `src/panes/ViewerPane.tsx`, `src/panes/NoteEditor.tsx`, `src/ViewerTabs.tsx` |
| AI pane overlay wiring inside React effects has no test: `usePaneControl`'s observers, its frame-or-100-ms measuring, the scroll listener that feeds `ownerScrolledBy` (unit tested itself) and remembers the AI's scroll, `onText` reaching `paneLoaded`, `PdfBody`'s `onMedia` effect reaching `paneMedia`, and the `shown` guard on `SplitPane`'s PDF stat. The store functions they call are unit tested; killing these mutants needs a DOM test dependency | `src/panes/PaneOverlay.tsx`, `src/panes/SplitPane.tsx` |
| Preview zoom wiring inside React effects and JSX handlers has no test: the `.viewer` `onKeyDown`, the preview body's `tabIndex`, the text wheel hook staying off for images, the `ResizeObserver`, the image `onLoad`, the media listener effect, the `keepMediaZoom` effect, `useKeepReadingPosition`'s effects and the font size on a `.pdf` shown as text (rendered after its byte check). The handlers they call are unit tested; killing these mutants needs a DOM test dependency | `src/panes/PreviewZoom.tsx`, `src/panes/ViewerPane.tsx` |

### Planned work

| item | evidence |
|---|---|
| Local services in Margin: web panes are merged (PR #17); add to the For AI agents section in Settings, under the agent prompt, this help text: "An agent can also build a small page for you, served on 127.0.0.1 (for example `python3 -m http.server 8080 --bind 127.0.0.1` in a folder it made). Add its address once under Web panes to open it beside your files." and append to `agent_prompt()` in `bridge.rs`: "To show the owner a page, serve it on 127.0.0.1 on a port from 8000 to 8999 from a folder you made for it, tell them the address, and ask them to add it under Settings, Web panes. You have no tool that opens a web pane." Update `docs/AGENT-SERVICES.md` "When Margin has web panes" and the prompt test with it | `docs/AGENT-SERVICES.md` |
| Review marks, the phase after eyes and hands (eyes and hands is merged, PR #8: `margin_get_state`, `margin_open_diff`, `margin_split_file`, `margin_close_my_tab` and the `margin_pane_*` tools in `src-tauri/src/bridge.rs` and `pane_control.rs`) | owner-only: ask the owner for scope |
| Files pane header, rest of the design: Follow AI, a branch chip per view, views in Cmd-K and saved workspaces | owner-only: the owner holds the design proposal; ask for it |
| Multi-root, per-file edit timeline, review notes pad | `docs/PLAN.md` P6 row |
| Homebrew cask, Developer ID signing and notarization | `docs/PLAN.md` P7 row and open decisions |
| Office quick look, virtualised tree and recent list, collapsible JSON | `docs/PLAN.md` "Known gaps" |

### Not verified in a live window

Real drag and drop, native menus, Cmd-W/Cmd-Q handling, the quit guard's prompt, real 1Password and `gh`
prompts, a real Trash round trip (PR #1); the AI presence layout, live event and Option-click (PR #5); Markdown link clicks, the line jump and the heading scroll; the AI pane overlay in a live window: a real
`bridge-pane` round trip and its 2 s wait, smooth scrolling and telling an owner scroll from the AI's and the layout's, the overlay through a preview
font size change, a pane resize and a file rewritten on disk (branch `feat/NO-JIRA-ai-pane-control`; the `panectl`
scene renders the overlay in headless Chrome only).
Agents check layout through `SCENE=... scripts/screenshot.sh` renders only; live behaviour needs the owner.
