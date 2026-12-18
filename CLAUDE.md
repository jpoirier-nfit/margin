# Margin

A read-only review app for macOS: look at files and at what AI workflows changed. It never changes code or other
files in the trees it shows; it writes only the notes the owner edits, the file-tree operations the owner
runs (move, copy, rename, new folder or file, move to Trash), and a fetch the owner asks for updates
remote-tracking refs under `.git`. Tauri 2 (Rust backend) + React/TypeScript frontend. Solo project.

The plan and phase status are in `docs/PLAN.md`. Read it before adding a feature.
Maintaining the repo, roles for a team of agents, review checklists and the backlog: [docs/MAINTAINING.md](docs/MAINTAINING.md).

## Layout

| path | what |
|---|---|
| `src/main.tsx` | entry; an `ErrorBoundary` shows a render crash with Reload and a reset of saved `margin.*` state |
| `src/frameGuard.ts` | imported first by `main.tsx`; clears the page and stops if the app is loaded inside a frame |
| `src/App.tsx` | toolbar (root picker, search, View menu, Settings, Connect Claude), dockview pane layout (saved to localStorage) |
| `src/ViewMenus.tsx`, `src/lib/viewMenus.ts`, `menuNav.ts` | the toolbar root box and its "..." options menu (Browse..., recent roots, the global filters: respect `.gitignore`, Hide system files..., Show hidden files in the tree), the "+" menu after the Files tabs (new view, open folder, recent roots), Cmd-T and Cmd-O, a tree folder dropped on the strip; the menus as data and their keyboard rules (unit tested) |
| `src/styles.css`, `src/tabstrips.css` | app styles, including the `--z-*` stacking scale; one style for every tab strip (dockview pane tabs, the pinned bar, the open-file bar), the Claude tab mark and the note editing mark |
| `src/panes/` | one dockview panel each: `TreePane` (the files tree, under a breadcrumb of its root (`Breadcrumb`, with the pure path logic in `lib/crumbs.ts` and the navigation in `lib/paneNav.ts`) and a `..` row (`UpRow`), with multi-select, drag and drop, cut/copy/paste, inline rename, Trash and a context menu when file operations are on), `ViewerPane`, `RecentPane`, `ChangesPane` (compare bar + changed files), `GitPane` (branches, sync), `SplitPane` (one read-only file the AI split beside the preview, with the AI's overlay from `PaneOverlay`); `DiffView` renders inline or side-by-side diffs inside the viewer; `NoteEditor` is the note editor |
| `src/SearchBox.tsx`, `PinBar.tsx`, `QuickLook.tsx`, `ToolbarExtras.tsx`, `ConnectClaude.tsx` | the toolbar search box with its results dropdown, pinned tabs, Space quick look, toolbar items (history, theme, shortcuts), the Connect Claude button and the For AI agents section of Settings |
| `src/panes/NoteEditor.tsx` | the `.md`/`.txt` editor with autosave and conflict handling |
| `src/panes/WebPane.tsx`, `src/WebPaneSettings.tsx` | a web pane (`web:<n>`): the sandboxed frame, its header (address, Reload, Open in browser), the server-down message with Retry, the lock mark and the locked-close question; the Web panes section of Settings and of the View menu |
| `src/lib/webUrl.ts`, `webUrlCases.json`, `webBookmarks.ts`, `webPanes.ts` | `checkWebUrl`, the one address rule for web panes, and its shared cases; bookmark list logic and parsing; what a pane loads (`resolveWebPane`), locking, closing and its load steps (`webPaneStep`) (unit tested, no I/O) |
| `src-tauri/src/preview.rs` | what the window may load from disk: the asset scope for previewed media (`media_file`) and the `margin-pdf:` handler (`pdf_response`) |
| `src-tauri/src/web_pane.rs` | `check_url`, the address rule in Rust (the navigation guard and the probe use it), and `probe`, a TCP connect to the page's port with nothing sent |
| `src/screenshot/` | fake project and mocks used by `task screenshot` to render the README image |
| `src/lib/syncFailure.ts`, `panes/SyncFailureView.tsx` | a failed fetch as the UI shows it: kinds, backoff per kind, the calm message with Copy buttons |
| `src/lib/gitStore.ts`, `compare.ts`, `diff.ts` | git state (selection, changes, sync), compare wording and defaults, unified-diff parsing |
| `src/ViewerTabs.tsx`, `src/lib/tabs.ts`, `closeTab.ts` | the preview's tab strip (preview tabs are italic, a double click keeps a file; per-root, restored on launch; a tab Claude opened through the bridge is kept, marked and saved with `source: 'claude'`, and pinning it clears the mark), its pure list logic and cap of 20, Cmd-W |
| `src/AiPresence.tsx`, `src/lib/presence.ts` | the toolbar's AI indicator and its popover, the "Hidden AI tabs" chip strip, the AI tab mark; the activity store, the state rules and `aiActive` (unit tested with a fake clock) |
| `src/lib/history.ts`, `pins.ts`, `theme.ts`, `search.ts`, `bridge.ts` | back/forward, per-root pins, dark/light/system theme, search helpers, the bridge to the Claude MCP server (the UI report it reads and the display actions it sends) |
| `src/lib/paneControl.ts`, `paneControlStore.ts`, `src/panes/PaneOverlay.tsx` | AI pane control in the UI: the pure overlay model and its rules (caps, replace by id, clamping, stop-on-error, dropping on reload, the report), the in-memory models and the `bridge-pane` handler, and the measuring hook and SVG overlay (unit tested, the overlay by server render) |
| `src/lib/selection.ts`, `selectionDom.ts` | the owner's text selection for the bridge: the in-memory selection, its lines and send cap, clearing it when its file leaves the screen (unit tested); reading it from the DOM |
| `src/lib/store.ts` | the app store (root, selection, git map, fs-change tick), persisted to localStorage; the other stores are `gitStore.ts`, `theme.ts`, `hiddenStore.ts`, `settingsStore.ts`, `gitAuth.ts` and `fileOpsStore.ts` (in memory only) |
| `src/PaneActions.tsx`, `src/lib/dockLayout.ts`, `src/lib/dock.ts` | pane header buttons (float, dock, maximize), minimum sizes, snap/clamp/balance math (unit tested), and the dockview operations built on them (float, dock home, balance, sash double-click) |
| `src/lib/dock.ts`, `panes.ts`, `treePanes.ts`, `roots.ts` | dockview layout and the View menu, pane ids and saved-layout repair, per-pane files views and their tab titles (`treePaneTitles`: the root in `~` form from the backend's `home_dir`, shortened, equal titles told apart), recent roots and per-root views |
| `src/lib/persisted.ts` | validates everything read back from localStorage (unit tested) |
| `src/lib/fileOps.ts` | file operation records and actions (a `batch` is one undoable action made of several calls), the session undo/redo stack (each entry keeps its root), cut/copy clipboard, multi-select helpers (unit tested, no I/O) |
| `src/lib/fileOpsStore.ts` | runs tree operations: the one session `UndoStack` (cap 100, in memory, gone on quit), clipboard, each files pane's selection, inline rename, the conflict question, the toast; after an operation it refreshes the tree, points tabs and pins at moved paths (`followMoves` in `store.ts`) and selects the results (unit tested end to end against a fake `invoke`) |
| `src/lib/treeSelection.ts`, `treeMenu.ts`, `conflicts.ts`, `opText.ts`, `names.ts` | pure tree logic: click/Cmd/Shift/Cmd-A selection, drop target and refusals, the context menu items with disabled reasons, key routing, the Replace/Keep both/Skip flow with apply to all, toast and Undo label text, the backend's name rules (unit tested) |
| `src/FileOpsUI.tsx`, `src/SettingsMenu.tsx` | the Undo toast, the conflict dialog, Cmd-Z handling and the Edit menu swap; the toolbar Settings popup |
| `src/lib/settings.ts`, `settingsStore.ts` | program settings (`fileOps` switches), validated on load (unit tested), and the live store the tree reads |
| `src/lib/noteSaver.ts`, `keys.ts`, `themeModel.ts` | note saving (one write at a time, flush on close, drafts), the typing-in-a-field check, theme types |
| `src/panes/PreviewZoom.tsx`, `src/lib/zoom.ts`, `previewZoom.ts` | preview zoom: the header controls, Cmd-+/-/0, wheel and pinch input, zoomable images and video; the pure clamp, step, wheel, key and fit/pan/anchor math (unit tested); the zoom state per open file |
| `src/panes/MarkdownView.tsx` | rendered Markdown in its `.markdown` box (which takes the preview font size) for the viewer, the AI's split pane, Quick Look and the note preview; headings get `user-content-` ids; `MdLink` renders each link |
| `src/lib/mdLinks.ts`, `headings.ts`, `followLink.ts` | Markdown links: `resolveLink` (pure: href and viewed file to a web URL, a file with a line or heading, a same-document heading, or nothing), GitHub heading slugs and the rehype plugin that sets ids, and following a link (root checks, `openFile`, notices) (unit tested) |
| `src/lib/api.ts` | typed wrappers over every Tauri command |
| `src/lib/fileKind.ts` | extension to viewer mapping, csv parser, formatters (unit tested) |
| `src/UpdateBar.tsx`, `src/lib/releaseUpdate.ts` | the update status and Check for update button (hidden in dev mode): the local updater's progress, or for a downloaded build the release check, the install confirm and its states (`releaseUpdate.ts`, unit tested, no I/O) |
| `src-tauri/src/fs_ops.rs` | filesystem queries (unit tested, read-only) |
| `src-tauri/src/git_ops.rs` | git info, compare, diff and fetch (read-only; fetch updates remote refs only). Every git process goes through `git_ops::Git`, which stops a repository's own config from running programs; a fetch is refused when the repository's own config names a program `-c` cannot blank (`remote.<n>.uploadpack`, `remote.<n>.vcs`, an unknown `*.command`-style key) |
| `src-tauri/src/hidden.rs`, `src/lib/hidden.ts`, `hiddenStore.ts`, `src/HiddenMenu.tsx` | the hide-system-files matcher (a custom line of only `*` and `?` is ignored) shared by the files tree, recents, changes, search and the bridge's lists (display only; in git lists it holds back untracked files only, never a tracked change), its settings model and View-menu popup; the "Show hidden files in the tree" switch (`showInTree`, off by default, one setting for every view) is `treeHiddenEntry` in the Files options menu (`lib/viewMenus.ts`) |
| `src/lib/treeFilter.ts`, `panes/TreePane.tsx` (`TreeRows`, `RootRows`) | which listed entries the files tree draws: reads the backend's `hidden` flag only. With the switch off a hidden entry is left out (a hidden folder with its children; a folder holding only hidden files looks empty) unless it is a tracked git change or a folder holding one (the git map already leaves untracked hidden files out), or it is kept: a selected row, the app's selected file or the pane's cursor, the row being renamed, a path on the cut/copy clipboard, or a path the owner's operations made this session (`made` in `fileOpsStore.ts`, newest 200, in memory; a moved or copied folder is in it, the hidden files inside it are not), and the folders holding those. When every entry of the root is left out the tree says "N hidden. Show hidden files". Cmd-A and Shift ranges read the rows on screen (`visibleRows`), so they take only drawn rows: tests render the rows and check which paths are drawn, and run select-all and Trash over drawn rows; the DOM read itself is not tested. A paste conflict with an item left out of the tree says "(hidden in the tree)" |
| `src-tauri/src/fetch_error.rs` | classifies a failed fetch (auth, offline, remote gone, timeout, other), redacts URL credentials |
| `src-tauri/src/git_auth.rs`, `src/lib/gitAuthModel.ts`, `gitAuth.ts`, `panes/GitAuthDialog.tsx` | signing in when a fetch needs a login: routes (env token, gh, 1Password item, 1Password SSH agent), approved hosts, settings under `margin.gitauth.v1`. A token reaches git only in that one process's environment, through a host-scoped inline credential helper. Signing in is refused when the repository's own config sets a proxy or `http.*` setting, or when any remote is not on an approved host |
| `src-tauri/src/search_ops.rs` | fuzzy name search and content search (read-only) |
| `src-tauri/src/bridge.rs` | local MCP server on 127.0.0.1 so Claude Code can read files and what Margin shows, and change what it displays (read-only for files) |
| `src-tauri/src/pane_control.rs` | the bridge's pane tools: argument checks, the AI-pane check, the pane budget, the `bridge-pane` round trip to the UI, pane models with fingerprints, `margin_pane_read` (unit tested) |
| `src-tauri/src/recent_cache.rs` | the bridge's short-lived cache of each folder's newest files and notes, and of the git branch |
| `src-tauri/src/perf_tree.rs` | test only: a large ~/dev-shaped temp tree for the bridge's timing tests (`cargo test --lib profile_reads -- --ignored --nocapture` prints a profile) |
| `src-tauri/src/notes_ops.rs` | note writes: create folder, create note, save note |
| `src-tauri/src/file_ops.rs` | file-tree writes: move, copy, duplicate, rename, new folder, new file, move to Trash, put back (unit tested) |
| `src-tauri/src/release_update.rs` | updating a downloaded build from the latest published GitHub release: version, release JSON, asset, URL, redirect, checksum and Info.plist checks, and the install with its atomic swap (unit tested against fakes and temp folders) |
| `src-tauri/src/release_sys.rs` | the real HTTPS client (`ureq`, rustls) and `hdiutil`, `ditto`, `codesign`, `xattr` and `open` behind `release_update`'s traits; its ignored tests run them on a fake .dmg and read the real API |
| `src-tauri/src/lib.rs` | Tauri commands, the fs watcher, updater status and release update commands |
| `scripts/` | self-update pipeline (see below), `screenshot.sh`, and the release scripts: `bump-version.sh`, `release-lib.sh` (version checks shared with the workflows) and its tests `test-release-lib.sh`, plus `test-cut-release.sh`, which runs the Cut release and release workflow steps against temporary repositories with `test-fake-gh.py` standing in for the GitHub API |
| `.github/workflows/cut-release.yml` | Cut release, run from the Actions tab: picks the version from a bump, checks, commits the bump to `main`, tags it and calls `release.yml` |
| `.github/workflows/release.yml` | builds the universal .dmg into a draft Release for a version tag on `main` (pushed, or from Cut release) |
| `docs/` | `PLAN.md`, `AGENT-SERVICES.md` (the convention for a local page an agent serves on 127.0.0.1) and the README screenshots (`screenshot*.png`) |

## Rules

- **Reviewing is read-only.** Two modules write into a reviewed tree, plus `git_ops::fetch` (remote-tracking
  refs, when the owner fetches or turns on auto-sync, which is off by default). `bridge.rs` writes
  `bridge.json` in the state dir and reaches neither write module; its tools stay read-only for files. Besides
  `bridge.json` it changes only its in-memory activity record, selection, rate limit, pane models and pane budget, and its display actions only
  change what the UI shows (a test runs every tool call, valid and refused, and checks the tree did not move).
  - `src-tauri/src/notes_ops.rs` edits text: create a folder, create a note, save a note. Notes are `.md`,
    `.markdown` and `.txt` only; saves are atomic, never overwrite on create, refuse a file that changed on
    disk, and stay inside the root (symlinks included). Editing the contents of any other file type stays off.
  - `src-tauri/src/file_ops.rs` runs file-tree operations the owner starts: move, copy, duplicate, rename,
    new folder, new file (a note, any other extension refused, unless "any file type" is on in Settings),
    move to Trash and put back. It never deletes permanently (a replaced item goes to the Trash), renames
    with `renamex_np(RENAME_EXCL)` so an item that appears at the destination is never replaced, stays
    inside the root without following a symlink item, refuses the root, home, `/` and `.git` in any case,
    runs only in a root the frontend registered (`register_root`, `OpenRoots`) and never with home, a folder above it,
    `/` or a system folder as the root (the same check covers `notes_ops` writes), copies regular files, folders and
    symlinks only (a pipe, socket or device is refused), and puts earlier items back when a multi-item operation fails. Each command takes the UI's `fileOps` settings and refuses when a
    switch is off. Undo (`move_exact`, `restore`, `trash_for_undo`) needs only the master switch.
  - In the tree, a switch that is off disables its menu items with the reason and drops its key and drag; the master switch off
    leaves the read-only tree (notes, Reveal in Finder, Copy path, panes). With the master switch on, New note and New folder go
    through `file_ops` (undoable), and New folder is disabled with its reason when its switch is off; with the master switch off
    both use `notes_ops`. New note always makes a note; only New file (any file type on) takes another name.
  - Before an operation moves, renames or trashes a note open in the editor, `fileOpsStore` saves it (`flushNotes` in
    `noteSaver.ts`) and refuses when the save is refused. Undo and redo run as one batch: a failure puts back what ran and
    keeps the entry. Undo of a create or copy refuses once the item's time or size changed after it was made.
  Margin is not a code editor: do not add syntax-highlighted editing or a third write path without the owner
  asking. The release updater (`release_update.rs`) writes only outside reviewed trees: the app bundle it
  replaces, a staging folder next to it, `previous/Margin.app`, `installed-release` and `update-status.json` in
  the state dir, and a download folder in `~/Library/Caches/Margin/release-update/`.
- **Web panes get no IPC.** A web pane's page is an iframe sandboxed to `allow-scripts allow-same-origin
  allow-forms` (`WEB_FRAME_SANDBOX`). Tauri injects its scripts and invoke key into the main frame only, the frame's
  origin is never the app's (`checkWebUrl` refuses `appOrigin`), and no capability lists a remote URL
  (`no_capability_reaches_a_web_page_and_there_is_no_global_tauri`). Do not add `allow-top-navigation*`,
  `allow-popups*`, a `remote` capability or `withGlobalTauri`. `checkWebUrl` (`webUrl.ts`) is the single validator,
  mirrored by `web_pane::check_url`; both run `webUrlCases.json`. Every frame navigation passes `may_navigate` in
  `lib.rs` (`guard_navigation`), which emits `web-pane-blocked` for a refused one. The guard cannot tell frames apart,
  so what it lets any frame reach is the app document, `about:`, `margin-pdf://localhost` and a `check_url` address;
  keep that list that short, and never let a frame go to `asset:` (a document there could read every file in the
  asset scope). `on_page_load` (main frame only) sends the window back to the app if it ever shows anything else
  (`keep_main_frame_on_app`). A page can still navigate a frame of its own to `tauri://localhost`, which is the app's
  origin: Tauri injects nothing there, and `src/frameGuard.ts`, imported first in `main.tsx`, stops the bundle from
  running in it (WebKit does not apply the CSP's `frame-ancestors 'none'` to the custom scheme). The CSP's
  `frame-src` lists `margin-pdf:` and the two loopback hosts. The bridge cannot open or drive a web pane; it reports
  one as a pane of kind `other`.
- **What the window loads from disk** (`preview.rs`). The asset scope in `tauri.conf.json` is empty; `allow_media`
  adds one previewed file at a time, and only one `MimeType::parse` would send as `image/`, `video/` or `audio/`
  (`media_file`). PDFs go through `margin-pdf:` only: `allow_pdf` records a previewed PDF, and `pdf_response` reads
  it once, checks those bytes start with `%PDF-` and sends them as `application/pdf` with `nosniff` and
  `default-src 'none'` (no `sandbox`: WebKit then shows nothing, CSP or attribute). Tauri counts a custom scheme as a local origin for
  commands, so `margin-pdf:` must never send anything but checked PDF bytes. Both commands return the canonical path
  and the UI names that path: Tauri's scope check follows one symlink step without resolving a relative target, so a
  symlink's own path never matches. A PDF over `PDF_MAX_BYTES` is refused, at most `PDF_READS` are read at once.
  The PDF frame has no sandbox attribute, and `may_navigate` allows loopback for every frame, so the preview frames it
  inside a script-free `srcdoc` wrapper whose policy, first in the document, is `frame-src margin-pdf://localhost`
  (`pdfWrapper`), the same host `may_navigate` allows: that policy is what stops a link in the PDF loading a page
  there. Links to web pages and other addresses are blocked; links inside the document work, a link to another shown
  PDF loads it, and an `about:` link can blank the frame (nothing runs in it). Neither serves the state folder
  (`keep_state_out`). Do not widen the scope to folders, and do not frame a file through `asset:`. Media files
  Tauri types as `text/html` do not preview: `infer` places an MP3 only by an ID3 tag or `FF FB`, `FF F3`, `FF F2`,
  so ID3-less files in other framings (`FF FA`, `FF E3`, `FF E2`) are refused, as are BigTIFF and empty files.
- **Network.** Margin reaches the network in four places only: `git_ops::fetch` (and the sign-in test), the
  bridge (127.0.0.1 only), the release updater, and the web pane probe (`web_pane::probe`, a TCP connect to
  127.0.0.1, or ::1 for `localhost`, on an address `check_url` allows, closed at once with nothing sent, at most `MAX_PROBES` (4) at
  once; the page itself is loaded by the frame). The updater sends only unauthenticated HTTPS GETs to
  `api.github.com` (`/repos/jpoirier-nfit/margin/releases/latest`; a redirect may lead only to
  `api.github.com`) and to release downloads on `github.com` (a redirect may lead only to `github.com`,
  `objects.githubusercontent.com` or `release-assets.githubusercontent.com`), at most 5 redirects, each https
  on the default port with no user name in it; no token, cookie or proxy, the API answer capped at 1 MiB, the
  .dmg at 500 MiB. Keep it that way.
- A new filesystem query goes in `fs_ops.rs`, a git query in `git_ops.rs` run through `git_ops::Git`, each
  with a test, then a thin command in `lib.rs`,
  then a wrapper in `api.ts`. Tauri commands that do I/O are `async` so they stay off the main thread.
- Panes share state through the stores (`useApp()`, `useGit()`, the theme hook); they do not talk to each other directly.
- `isNote` in `fileKind.ts` and `is_note_path` in `notes_ops.rs` must list the same extensions.
- A new file type is one line in `fileKind.ts` plus a case in `ViewerPane.tsx`.
- Persisted state, one localStorage key each, every one checked on load:
  - `margin.state.v1`: `PERSISTED` in `store.ts` (includes `pinsByRoot`, `viewsByRoot`, `tabsByRoot`, `activePane` and
    `panes`; a saved tab is `{ path, permanent }`, or `{ path, permanent: true, source: 'claude' }` for one Claude opened, with
    `hidden: true` while it is a chip),
    checked field by field in `persisted.ts`. Back/forward history is per session and not saved.
  - `margin.layout.v1`: the dockview layout, dropped by `isBrokenLayout` in `panes.ts` when it cannot be restored. A
    split pane is saved in it as `split:<n>` with its file in `params.path`, a web pane as `web:<n>` with its
    bookmark id in `params.bookmark` (at most `MAX_WEB_PANES`, 6, kept by `capWebPanes`; `restoreLayout` in
    `dock.ts`).
  - `margin.git.v1`: compare selections, reviewed commits, `autoSyncOptIn`, interval, diff layout (`loadGit`).
  - `margin.gitauth.v1`: sign-in routes and approved hosts, never a token (`loadAuth` in `gitAuthModel.ts`).
  - `margin.hidden.v1`: hide-system-files categories, custom patterns and `showInTree` (`parseHidden` in `hidden.ts`;
    a missing or non-boolean `showInTree` reads as off).
  - `margin.settings.v1`: `fileOps` switches, `preview` (`fontSize`, `mediaZoom.image`, `mediaZoom.video`: `'fit'` or a
    factor; a font size or zoom that is not a finite number falls back, one out of range is clamped), `webBookmarks`
    and `webBookmarkSeq`, the counter bookmark ids come from so a deleted id is never reused (`parseSettings` in
    `settings.ts`, `parseBookmarks` in `webBookmarks.ts`, which drops each entry whose id, name or address fails its
    check).
  - `margin.theme.v1`: dark, light or system.
  File-operation undo history is per session and not saved. Add a new field to its checker too. Renaming or
  reshaping one needs a new storage key version, or old saved state breaks the app on launch.
- **Markdown links.** A link opens a file only through `openLinkedFile` in `followLink.ts`: the path resolved against
  the viewed file's folder must be inside the open folder both as written and after `canonicalize_path` (a symlink
  escaping the root is refused), and the canonical path that passed the check goes through `openFile` (as a bridge
  open does), so a symlink changed after the check cannot redirect it. A missing file says "File not found", a path
  outside "Outside the open folder"; a folder is revealed in the tree (`revealFolder`). `http:` and `https:` (any
  case) open in the browser (`openUrl`), except a `localhost` or `*.localhost` host, the app's own origins, which
  does nothing; so does every other scheme (`mailto:`, `javascript:`, `data:`, `vbscript:`, `blob:`, `tauri:`,
  `asset:`, `file:` with another host) and `//host`. Only a web link renders an `href`: every other link has none,
  so a middle click or the context menu cannot point the window at it. Cmd-click acts like a click. The href and
  resolved path appear only as tooltip text. A link in a file the AI opened follows the same path and no other.
- Run `task check` before calling a change done. It is the same gate the auto-updater applies.

## Running and shipping a change

- `task dev` runs the app with hot reload. A frontend edit shows in the open window within about a
  second and keeps state. A Rust edit recompiles (30 to 90 seconds) and relaunches the window.
- An installed app updates one of two ways. A build made from a local checkout (`task install`, into
  `~/Applications/Margin.app`) follows that checkout's local `main`; a downloaded build, usually in
  `/Applications`, follows the latest published GitHub release (`release_update.rs`, below). For the
  local-checkout build, a LaunchAgent (`scripts/agent.sh`, `task agent:install`, loaded
  only when the owner asks) watches the local `main` branch: when it moves, `scripts/auto-update.sh`
  builds the committed tree, runs `task check`, swaps the app and restarts it. Layout, root and
  selection are restored from localStorage. A failed build leaves the running version alone and
  the app shows "Update failed".
- Shipping to the local-checkout build = merging to local `main`. Do that only when the owner says to ship.
  Work happens on a branch; local `main` is what that build follows. The `ship-change` skill is the owner's
  local-checkout workflow: it merges the branch into local `main` and installs. Agents working through pull
  requests do not use it.
- `task rollback` restores the previous installed build of a local-checkout build. `task agent:status` shows
  updater state.
- A build whose checkout is gone (a downloaded .dmg) updates from GitHub instead (`update_mode` says
  `release`): Check for update reads the latest **published** release (drafts and pre-releases are invisible to
  it, so a release must be published first) and, only when it is newer than the running version and the owner
  confirms, `install_release` gets the confirmed tag and nothing else, fetches the release again and refuses
  unless that tag is still the latest published one (the download URLs come from the pinned template). It
  takes an exclusive lock in the download folder (a second copy of Margin gets "another copy is installing"),
  detaches any image still mounted there and removes what an unfinished install left there and in
  `.margin-update-<pid>-<nanos>` folders next to the app, then downloads
  `Margin_<version>_universal.dmg`, checks it against `Margin_<version>_universal.dmg.sha256`, mounts it
  read-only, requires exactly one `Margin.app` whose Info.plist says `com.jpoirier.margin` and that version,
  copies it next to the running bundle with `ditto`, runs `codesign --verify --deep --strict`, clears the
  quarantine mark, swaps it in with one `renamex_np(RENAME_SWAP)` and moves the old copy to
  `previous/Margin.app`, replacing the copy there only once the move succeeded. Every tool run has a time limit
  (120 s for `hdiutil attach`, `ditto` and `codesign`, 30 s for the rest). On a failure the image is detached,
  the download and staging folders are removed and the running app is as it was, with one exception: when the
  new copy is in place, the old one cannot be moved to `previous/` and swapping back fails as well, the new
  version stays, the error names the staging folder holding the old copy, and that folder stays until the next
  install removes it. A swap macOS refuses for permission (App Management on macOS 13 and later) says to allow
  Margin under System Settings > Privacy & Security > App Management or to install the .dmg by hand. It refuses
  a bundle it cannot write (for example `/Applications` for a standard account), any bundle under `/Volumes/`
  or run through App Translocation, and a build with a local checkout. Once an install finished, the process
  installs nothing more and Check for update offers the restart. After saving open notes it quits and reopens
  the new copy once this process has exited.
- On a downloaded build the replaced copy is `~/Library/Application Support/Margin/previous/Margin.app`;
  `scripts/rollback.sh` needs a checkout, so such a user restores it by hand: quit Margin, then move
  `previous/Margin.app` over the app in Applications in Finder.
- Releases are ad hoc signed and not notarized. The checksum guards against a corrupt or partial download,
  not against a compromised release: whoever can publish a release can publish a matching checksum.
- The window position, size, maximized and fullscreen state come from `tauri-plugin-window-state`, saved on a normal quit to
  `~/Library/Application Support/com.jpoirier.margin/.window-state.json` (a killed app loses the last change).
- State files live in `~/Library/Application Support/Margin/`; the build cache is
  `~/Library/Caches/margin-build/`.

## Releasing

Releases are built from `main` only, and a release is never published automatically.

1. Merge the work to `main`.
2. In the Actions tab, run **cut release** on `main` and pick a **bump**: `major`, `minor`, `patch` (the default)
   or `current`. `major`, `minor` and `patch` take the version the version files on `main` say and bump it
   (`0.9.9` gives `1.0.0`, `0.10.0` or `0.9.10`). `current` releases the version the files already say, with no
   commit. While the files say a version that has no tag and is greater than every `v*` tag, a bump is
   refused: release that version with `current` first.
3. The `check` job refuses a run that is not on `main`, a commit that is not `main`'s tip, version files that
   do not all say the same version, and a release version that is not greater than the highest `v*` tag or
   whose tag already exists. For a bump it runs `scripts/bump-version.sh` on the runner, which sets the
   version in `package.json`, `package-lock.json` (root and `packages[""]`), `src-tauri/Cargo.toml`,
   `src-tauri/Cargo.lock` (the `margin` entry) and `src-tauri/tauri.conf.json`, and uploads those five files
   as an artifact (kept 7 days) before any build script, proc macro, npm install or test runs. Then, on that
   tree, it runs
   `bash scripts/test-release-lib.sh` and `bash scripts/test-cut-release.sh` (together `task test:scripts`),
   the typecheck, the frontend tests, clippy and the Rust tests, and fails if `HEAD` moved or the version
   files are no longer the bytes it uploaded.
4. The `tag` job runs no project code and does not trust the artifact. It refuses a checked commit that is
   not the run's commit, works out the version again from `package.json` in the checked commit and the bump,
   and refuses it unless it matches the `check` job's and is greater than every other `v*` tag; a bump that
   is about to make a new commit also refuses a `vX.Y.Z` tag that already exists. It rebuilds the five files from the checked commit the way
   `bump-version.sh` writes them, refuses an artifact that is not exactly those bytes, and commits them to
   `main` through the GitHub API as `chore: release vX.Y.Z` by `github-actions[bot]` (unsigned), with the
   checked commit as the only parent, moving `main` only as a fast-forward and only while `main` is still the
   checked commit. This is a direct push to `main`, so it works only while `main` has no branch protection or
   ruleset that requires pull requests. Then it creates the annotated tag `vX.Y.Z` on the release commit
   (for `current`, on the checked commit) and never replaces an existing tag. Then `release.yml` builds the
   .dmg into a draft Release; its `release` job refuses anything but exactly `Margin_<version>_universal.dmg`
   and uploads it with `Margin_<version>_universal.dmg.sha256` (`sha256sum` output), which the in-app updater
   needs.
5. The run's summary shows the bump, the old and new version, the commit and tag, and links the draft.
   Review it, then publish it in GitHub. Downloaded copies see it only once it is published.
6. v0.2.1 is the first release that contains the release updater, so an end-to-end in-app update needs a
   published release newer than the installed one. Try it by hand on a real install (a copy in `/Applications`
   installed from the v0.2.1 or later .dmg) before telling anyone it works: App Management on `/Applications` and
   Gatekeeper on a real machine are unverified and not covered by the tests.

To bump by hand instead, `task bump-version -- X.Y.Z` sets every version file and refuses a version that is
not greater than the current one. It does not commit, and on any failure or Ctrl-C it puts every version
file back. It ends with `cargo metadata --offline --locked`; if the bump fails resolving crates, run
`cargo fetch --manifest-path src-tauri/Cargo.toml` first. Merge it with a PR, then run cut release with `current`.

Write access: only the `tag` job and `release.yml`'s `release` job (which run no project code) get a token
that can write; every other job reads only and checks out without saved credentials.

Pushing a tag by hand (`git tag vX.Y.Z && git push origin vX.Y.Z`) also runs `release.yml`, with the same
checks on the tag: `vX.Y.Z`, a commit in `main`'s first-parent history, and every version file.

If the `tag` job fails before `main` moves, nothing changed: run cut release again. If it fails after the
release commit is on `main`, use **Re-run failed jobs** on that run within 7 days, while its artifact is
kept: the `tag` job finds its own release commit on `main` (and its own tag, if it made one) and carries on. Running cut release with `current` also
finishes the release, since the version files on `main` already say the new version. If a tag `vX.Y.Z` is
in the way, check what it points at before you delete it.

If the build or the draft fails after the tag exists: for a flaky failure, use **Re-run failed jobs** on that
run (the checks, the commit and the tag are not repeated). If a draft for the tag was already created, delete
it on GitHub before re-running: `release.yml` refuses to make a draft for a tag that already has a release
(draft or published). Otherwise delete the tag and any partial draft on GitHub, fix `main` with a PR, and run
cut release with `current`.

Anyone with write access to the repository can run cut release. A `release` environment with required reviewers on the
`tag` job (`environment: release`) adds a second approval only together with a tag ruleset that restricts
who can create `v*` tags and branch protection on `main`; without those, a writer can push a tag by hand or
dispatch from a branch whose workflow copy omits the environment. The workflow does not use one, and branch
protection that requires pull requests on `main` would also block the bump commit.

## Claude bridge

`bridge.rs` serves MCP over HTTP on 127.0.0.1 (port 47821, falling back to an OS-assigned port). Every request needs
the bearer token in `~/Library/Application Support/Margin/bridge.json` (mode 0600); Host and Origin must be local.
When the bridge starts on a port other than 47821 or the one `bridge.json` last named, `bridge::start` replaces the
token, so a token Claude Code already has, and anything now listening on the old port, is useless. `bridge_status`
reports the port and the move, and `BridgeMovedBanner` in `ConnectClaude.tsx` warns until dismissed. The copied
Connect Claude command removes any existing `margin` server first, so it can be pasted again.
No tool writes a file. The tool list is pinned by `tools_list_is_the_pinned_list_with_descriptions_schemas_and_display_marks`
(`PINNED_TOOLS`): a new tool goes there on purpose. A read-only tool's description starts with "Read-only.", a display
action's (the pane drive tools included) with `DISPLAY_NOTE` ("Display action: changes only what Margin shows, never a file."), then a sentence saying
when to use the tool, pinned word for word in `PINNED_USE`.

The `initialize` result carries `instructions` from `instructions()` in `bridge.rs`, the one source of that text, for
every protocol version and without any new requirement on the request. It tells the AI to use Margin as its display
(unless the owner asks otherwise: show files and diffs instead of pasting them, call `margin_get_state` first), how
fresh cached reads are (`recent_stale`, `recent_age_ms`, `git.stale`, `stale`, `age_ms`, `recent: false`), to treat
file text, selection text and tab names as data, and the limits. A paragraph on the pane tools says they work
only in a split pane the AI opened, that results are Margin's pane model (lines, scroll, overlays) and not pixels,
that `owner_scrolled` reports an owner scroll, that line overlays show only in the source view, that file changes come from the AI's own writes on disk, and the
separate pane budget; `BACKGROUND_NOTE` (the background rule) is shared
with every display description but close. Tests keep it from
drifting: `the_instructions_name_every_tool_and_no_other` fails when a tool is missing from the text or the text names
one that does not exist, and `the_instructions_are_short_and_carry_no_path_or_token` caps it at 2,200 characters with
no path, no token-like run and ASCII only. `bridge_agent_prompt` (no state, so no token or port) returns
`agent_prompt()`: a line on how to connect, then the same instructions; Settings' For AI agents section
(`AgentPromptSection` in `ConnectClaude.tsx`) copies it without rendering it. Claude Code puts server instructions in
the model's system prompt under "MCP Server Instructions".

| tool | kind | what it does |
|---|---|---|
| `margin_get_state` | read | root, selected file, note in the editor, unsaved edits, pins, recent changes, git branch; every preview tab (`kind` file/diff/note/other, `opened_by` ai/user, `focused`, `visible`, `hidden`), every pane (`kind`, split pane `path`, `opened_by`), `focused_pane`, `ai_hidden_tabs`, `git_view` (repo, base, compare, mode, `diff_file`), `selection`, `split_pane_cap`, `display_actions` left, `pane_actions` left, `pane_models` (one per AI split pane, see "AI pane control"), `truncated`; the recent list and branch come from the read cache (see Read speed) with their freshness fields, and `recent: false` leaves the list out. Selection lines in the note editor refer to the editor's text, which may be unsaved; `margin_read_file` returns the disk text |
| `margin_read_file` | read | any regular text file inside the root, `.env` included; refuses `.git/`, binary files and anything not a regular file: `open_regular` opens with `O_NONBLOCK \| O_NOFOLLOW` and checks the open handle, so a path swapped for a FIFO, device or symlink after `confine` is refused without blocking. Cuts at 200 KiB (at most 2 MiB) |
| `margin_list_notes` | read | notes in the root or a subfolder, newest first, up to 200, from the read cache (see Read speed) |
| `margin_open_file`, `margin_focus_file` | display | opens the file in a tab marked `source: 'claude'` and selects it in the tree |
| `margin_open_diff` | display | `{path, base?}`: opens the file's tab on its Diff tab. The event carries the repository holding the file (`git_ops::find_repo_root`). Without `base` the tab shows the Changes pane's comparison (`showDiff`); with `base` (letters, digits, `._/@^~-`, at most 200, not starting with `-`) `showAiDiff` in `gitStore.ts` sets `aiDiff`, and that file's Diff tab compares `base` with that repository's working tree. `aiDiff` is in memory only and the owner's saved `selections` never change for it; an unknown base shows git's error on the tab, and a media or PDF file (`hasNoTextDiff` in `fileKind.ts`, through `aiDiffFile`) shows the binary notice. The owner driving the diff view (`openDiff`, `showDiff`, `setViewMode`) drops `aiDiff`, and so does closing or hiding its tab (`dropAiDiffUnlessOpen`, run on every store change by `startBridge`). Refused outside a git repository |
| `margin_split_file` | display | `{path, direction: right\|below}`: opens a `SplitPane` beside the preview (`openSplitPane` in `dock.ts`); a file already split is shown again; refused at `MAX_SPLIT_PANES` (3, `panes.ts`, sent to the backend as `splitCap`); a restored layout keeps the first 3 (`capSplitPanes`) |
| `margin_pane_scroll` | pane | `{path, line \| fraction \| edge: top\|bottom, smooth?}`: scrolls the AI's split pane; exactly one target; a line past the end of the file or of the scroll range is clamped and the result says `clamped` |
| `margin_pane_highlight` | pane | `{path, action?: add\|clear, id, line, to_line?, start_col?, end_col?, colour?, note?}`: a line range, or a span within one line (1-based columns, end inclusive), with an optional plain-text note; `clear` with an id removes that one, without one all highlights |
| `margin_pane_draw` | pane | `{path, action?, id, shape: arrow\|box\|underline\|polyline\|label, anchor?: lines\|pane, points, colour?, width?, text?}`: points are `{line, col?}` (they move with the text) or `{x, y}` fractions of the pane (they stay put); arrow, box and underline take 2 points (an underline's on one line), a polyline 2 to 2000, a label 1 plus `text` |
| `margin_pane_batch` | pane | `{path, ops: [{op: scroll\|highlight\|draw, ...}], stop_on_error?}`: 1 to 50 operations in order, one UI change; each counts against the pane budget; with `stop_on_error` (the default) the first refused one skips the rest |
| `margin_pane_read` | read | `{path, from_line?, to_line?, max_bytes?}`: the pane's visible lines (or the range; one end alone reads 200 lines from it) numbered, read through `open_text`, the same open path, caps and binary refusal as `margin_read_file`, plus the pane model |
| `margin_close_my_tab` | display | closes the AI's split panes of the file, always, and its tab (shown or hidden, `closeAiTab` in `store.ts`) unless that is a note with unsaved edits or the note in the editor (`editPath`); never a tab the owner opened or pinned. The path is checked by its text only (`lexical_path`: no `..`, inside the root), so a tab whose file is gone still closes; it must match a reported AI tab or split pane |

Every display action except close checks its path like `margin_read_file` (`confine`: inside the root, symlinks
resolved, `.git/` refused) plus `checked_file`: at most 4096 bytes, no control characters, a regular file. A binary or
very large file is shown, not read. An open, focus or diff is refused when the reported tabs are at `tabCap` (20,
`MAX_TABS` in `tabs.ts`) and none is hidden or the AI's without unsaved edits and not the note in the editor (`tab_room`); `openTab` applies the
same rule: for `source: 'claude'` it closes only a hidden tab or the oldest Claude tab that is not in front, and
otherwise refuses with a notice.
The action then counts against the display rate limit and is emitted as the `bridge-open` event (`Display`, tagged by
`action`: `open`, `diff`, `split`, `close`, with `path`, `background`, and `repo` and `base` or `direction`);
`handleDisplay` in `bridge.ts` checks the path is under the root (and a diff's under its `repo`) again and carries it
out. A refused call never reaches the UI and uses no allowance; read-only tools use none either.

Results are requests. A display action's result is `{"requested": true, "background", "note"}`: the UI checks again and
may still refuse (the report it was checked against can be up to a second old), so every display description and
result end with `REQUESTED_NOTE`, telling the AI to read `margin_get_state` for what Margin shows.

Constants, all in `bridge.rs`: `DISPLAY_ACTIONS_PER_MINUTE` (60) over `DISPLAY_WINDOW` (60 s, a sliding window on a
monotonic clock, `RateLimit`; one more is a tool error naming the wait), `MAX_SELECTION_BYTES` (8 KiB),
`MAX_PATH_BYTES` (4096), `MAX_REF_CHARS` (200), `MAX_STATE_BYTES` (256 KiB for the whole `margin_get_state` result, both
copies of the state counted: `fit_state` halves the longest list, keeping focused and visible tabs and panes first,
until it fits and sets `truncated`), and `MAX_REPORTED_ITEMS` (64 tabs, panes, pins and unsaved notes) with
`MAX_LABEL_BYTES` (256), which `UiState::bounded` applies to every UI report before it is stored (`report_state`; a
root, selection or note path over 4096 bytes is dropped). A tool's text content is the compact JSON of its
`structuredContent`.

AI pane control. The pane tools (`pane_control.rs`) work only on a split pane the AI opened: the path goes through
`checked_file` (like a display action) and must equal a reported pane with `kind: split` and `opened_by: ai`, else the
error starts "pane closed:". A path that no longer exists but is exactly such a pane's path, checked by its text
(`lexical_path`: inside the folder, not the folder itself, no `..`) and not under `.git`, is that pane with its file
gone: the result says `file_gone`, clearing still works so an overlay cannot be trapped, and
every other operation, and `margin_pane_read`, is refused with "file gone:". Nothing about the owner's tabs, panes, selection or editor can be driven. Arguments are
checked field by field before anything is sent or counted: whole numbers in range (`MAX_LINE` 10,000,000, `MAX_COL`
100,000), finite fractions 0 to 1, colours only from `PALETTE` (yellow, green, blue, red, purple, grey; the UI maps
each name to its own value, so no CSS reaches it), stroke width 1 to 8, ids of 1 to 64 `[A-Za-z0-9_.:-]`, notes and
labels of 1 to 200 characters without control characters or Unicode format characters (category Cf: zero-width,
text-direction, soft hyphen, tag characters; `is_invisible`), at most 2,000 points a shape and 50 operations a batch, and
unknown keys refused. A refused call reaches no UI and uses no budget. Neither does a call made while no window listens: the
frontend reports `bridge_panes_ready` true once its `bridge-pane` listener is up and false when the bridge stops or
the page goes away (`pagehide`), and until then a drive call fails at once with "not ready". A call whose window does
not answer within `REPLY_TIMEOUT` gives its operations back to the budget (`PaneBudget::refund`). The operations then count against the pane
budget, `PANE_ACTIONS_PER_MINUTE` (600, a sliding minute, apart from the 60 display actions, which stay for open,
focus, diff, split and close; a batch counts each operation it sends and is refused whole when too few are left), and
go to the UI as the `bridge-pane` event (`{id, path, ops, stopOnError}`). The call waits up to `REPLY_TIMEOUT` (2 s)
for `bridge_pane_reply`; an answer for an id nobody waits for is dropped. `handlePaneRequest` in
`paneControlStore.ts` checks again that the path is a split pane in the dock under the root, applies the operations
with `applyOps` (`paneControl.ts`) as one model change, scrolls the pane, and answers with the model after them and
one status per operation (`applied`, `replaced`, `cleared`, `clamped`, `not_shown`, `refused`, `skipped`, with a
reason); the tool result says `unknown` for an operation the UI did not report.

The pane model is Margin's own model, never pixels: `view` (`source`, `rendered` Markdown, `other` or `loading`),
`total_lines`, `visible` lines (`approximate` outside the source view), `scroll_fraction`, the highlights and drawings
by id (no note text or coordinates), counts and caps (100 highlights, 200 drawings, 2,000 points in all, `PANE_CAPS`
in `paneControl.ts`), `owner_scrolled` and `notices`, which a drive result carries once: each notice and owner scroll is stamped with a
generation, an answer carries only the generations no earlier answer carried (two calls in flight do not both get
them), and those clear when `bridge_pane_reply` says a call took the answer; when it had stopped waiting, the next
answer carries them again. An owner scroll after an answer was built is stamped anew, so clearing that answer keeps it. The backend
adds `fingerprint` (size, mtime, FNV-1a hash of the first 2 MiB of text, the same `fnv1a32` on both sides; read again
only when the file's size, modification time, inode or change time changed, `PaneState::fingerprint`; at most 16
cached) and
`stale`: the file on disk is not what the pane loaded and the pane has not reloaded yet. The size, the modification
time (the pane reports `mtime_ms` from `read_text`'s `TextFile`, or from a stat for media; more than 1 ms apart, and
not when it is 0) and the hash are compared; an image, video, audio or PDF pane reports no hash, and a framed PDF
reports itself through `Body`'s `onMedia`. A model is cut to `MAX_MODEL_BYTES` (16 KiB) by halving its lists, with
exact counts and `overlay_truncated`. The UI pushes its models with `bridge_report_panes` (with a growing `seq`, so an
older report never replaces a newer answer); a pane missing from a report is gone.

Overlays live in memory only, never in localStorage, the layout or `bridge.json`, and go when the pane leaves the
dock (`prunePanes`). The file watcher reloads the pane; `reload` keeps every overlay by its line numbers and drops,
with a notice, a highlight or line-anchored drawing whose lines are gone, and a span highlight whose line got shorter
than its start; a span whose end is past its shorter line is cut to it, with a notice. The owner can scroll the pane: a scroll
that is neither the AI's nor the layout's sets `owner_scrolled` and a notice, and `visible` follows it.
`ownerScrolledBy` (`paneControl.ts`) decides: a scroll event that comes with a change of content height or text size
is the layout's (a reload that shortened the file, the kept reading position after a font size change), and one
between where the AI's scroll started and where it lands, within `AI_SCROLL_WINDOW_MS` (1 s instant, 3 s smooth), is
the AI's. `PaneOverlay` measures the code view (`.src[data-file-lines]`: the file's own lines,
never wrapped, so line N is one row at `lineTop + (N - 1) * lineHeight`) on the next frame or 100 ms later after a
resize, a reload, a font size change or a scroll, and draws SVG with `pointer-events: none`: line-anchored shapes
inside the scrolled body, pane-anchored ones over it. A column is a character (the highlight and draw descriptions say so, and give the 10,000-character limit below),
drawn in monospace cells (a tab to the
next multiple of 8); each line's cell offsets are worked out once per load (`cellOffsets`), and only for its first
`MAX_CELL_CHARS` (10,000) characters: past that, and past the end of the line, a column counts one cell. `SplitPane`
lays the overlay out once per model and measurement (`usePaneLayout`) and hands each layer its shapes. In rendered Markdown, a table or media there are no line rows, so line anchors are kept but not
drawn (status `not_shown`, and the highlight and draw descriptions say so; a Markdown file opens rendered until the
owner clicks Source; before the pane is measured, `expectedView` decides by file type: Markdown renders, CSV and TSV
show a table, JSON waits) and a scroll to a line is estimated and says so. Notes and labels are React text, never markup.

Background opens. The frontend reports `editingNote`: the shown file is the note in the editor, saved or not
(`editingNote` in `store.ts`; autosave saves about a second after typing stops, so unsaved edits are not the test).
While it is set, a display action carries `background: true` and the result says so; `handleDisplay` applies the same
rule on its own. In the background a tab is added without becoming active (`openTabInBackground` in `tabs.ts`) and
without moving the tree or history, a split pane is added `inactive`, and the note keeps the keyboard.

Ownership. A tab is the AI's while it has `source: 'claude'` and the file is not pinned (`isAiTab`). The owner makes
it theirs by pinning it, by opening the file deliberately (`openFile(path, true)`: a double click in the tree or
recent list, a search result, a pin; `openTab` clears the mark) or by double-clicking the tab (`claimFileTab`); a plain click that only switches tabs keeps the
mark.

Selection. `selectionDom.ts` reads the DOM selection inside an element with `data-sel-path` (the preview body, a split
pane). Lines are 1-based and come from the note editor's textarea or from a code view marked `data-file-lines`, which
`Code` in `ViewerPane.tsx` sets only when the text shown is the file's own (not for pretty-printed JSON); anywhere else
a selection has no lines. `readSelection` takes the document as an argument and is tested against a fake DOM.
`selection.ts` sends at most `SELECTION_SEND_CHARS` (one past 8 KiB) through `bridge_report_selection`
(`report_selection`), 150 ms after it settles. The backend's `accept_selection` refuses a path outside the open folder
(the same checks as a display action), cuts the text to `MAX_SELECTION_BYTES` on a character boundary with
`truncated`, and keeps lines only when `1 <= start <= end`; a refused report clears the stored one, and its error names
the path, never the text. `margin_get_state` returns it only while its file is under the current root. The selection
is cleared when its file leaves the screen (another tab, a closed tab or pane). It lives in memory only, on both
sides: never in localStorage, `bridge.json` or a log.

The frontend reports its state with `bridge_report_state` (`bridgeSnapshot` in `bridge.ts`, pushed on every store
change and polled every second for the editor and the dock) and reacts to the `bridge-open` event.

Read speed. An AI calls `margin_get_state` constantly, and walking a large root takes seconds (about 2.6 s on the
owner's `~/dev`, as the owner measured; the tests time a synthetic 29,220-file tree), so neither `margin_get_state` nor
`margin_list_notes` walks on the request thread. The tabs, panes, selection, `git_view` and `display_actions` come from the UI's live report and are
never cached. `recent_cache.rs` keeps, per folder and hide rules, the newest 10 files and newest 200 notes of one
walk (`fs_ops::walk_files`, the walk `recent_files` uses, so a fresh answer is the same list). Every limit is a field
of `recent_cache::LIMITS`:

- A listing is fresh while its walk started under 5 s ago (`ttl`); `age` counts from the walk's start, on the larger
  of the monotonic and the wall clock, so a listing from before the Mac slept is stale after it wakes.
- An older listing is returned at once with `stale: true` while one background walk replaces it. A folder with no
  listing waits up to 1 s (`cold_wait`), then gets the running walk's partial result, stale and truncated.
- A walk counts every entry it meets (files, folders, hidden and unreadable entries); a tree of up to 2,000,000
  entries (`max_entries`) is complete, and the walk marks its result truncated when it meets one more, reaches 30 s
  (`max_walk`) or is cancelled. A walk still running 10 s past `max_walk` (`watchdog_slack`) is abandoned by the next
  request: its result is never stored. A walk whose thread cannot start leaves no walk recorded, and so does one that
  panics in a build that unwinds (debug and test); release builds set `panic = "abort"`, so a panic there ends Margin.
- At most 2 walk threads are alive at once (`max_walks`), counted until each thread exits, abandoned ones included;
  a folder other than the open root may start one only while fewer than `max_walks - 1` are alive, so the open root
  always has a slot. A folder whose thread is still alive starts no new walk and keeps getting its stale (or empty
  and truncated) answer. A walk hung in the filesystem therefore holds its slot until the kernel returns, and with
  both slots held no folder refreshes until one does. 8 folders are kept (`max_folders`). Past 8, a folder with no walk
  running is dropped, other folders before the open root, oldest walk first; when every kept folder has a walk
  running, the request is answered empty, stale and truncated, and its folder is not kept. Worst case this holds
  8 x 2 x 210 stored entries plus two walks' buffers of 528, each entry at most two 1,024-byte paths: under 10 MB.
- Walks start only for a request (no periodic walk, no file watcher); one may finish after the request that started
  it returned. New hide rules (a new `Arc` from `hidden::set_current`) drop a folder's listing and cancel its walk;
  another root is another key.
- The git branch: the first ask for a repository runs git and waits up to 10 s (`git_timeout`); when git does not
  finish, `git` is `{"repo", "branch": null, "stale": true}`. Concurrent first asks share one git run. Later asks get
  the last answer at once, flagged `stale` once it is 5 s old, while one background check replaces it. A repository
  starts no new check while its last one is alive, and at most 2 git threads are alive at once (`max_git_checks`);
  past that a first ask answers the unknown, stale branch at once. Past 8 repositories the one answered longest ago
  is dropped.

`margin_get_state` adds `recent_stale`, `recent_truncated` and `recent_age_ms`, and `git.stale`; its optional
`recent: false` leaves out `recent_changed`. `margin_list_notes` adds `stale` and `age_ms`; its `truncated` covers
more than 200 notes or a stopped walk. A file Margin itself writes appears like any other change: on the first call
answered from a walk that started after the write. Time the calls on a running app with (reads `bridge.json`, never prints the token):

```sh
B="$HOME/Library/Application Support/Margin/bridge.json"; P=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["port"])' "$B"); for t in margin_get_state margin_list_notes; do python3 -c 'import json,sys;print("Authorization: Bearer "+json.load(open(sys.argv[1]))["token"])' "$B" | curl -s -o /dev/null -w "$t %{http_code} %{time_total}s\n" -H @- -H 'Content-Type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$t\"}}" "http://127.0.0.1:$P/mcp"; done
```

AI presence. A call is recorded after auth and after the path and method checks, before the call runs: `handle`
calls its `seen` callback with the call's name (the tool for `tools/call`, else the JSON-RPC method, else
`request`) only for a `POST /mcp` that passed the Host, Origin and token checks. A rejected request, another path
or another method never reaches it, so a page probing the port cannot light the indicator or protect a tab. The name
keeps ASCII letters, digits and `_./-` (anything else becomes `?`), at most 64 characters.
`bridge::ActivityLog` holds `bridge::Activity`: the last name, its wall time in epoch milliseconds, the session's
call count and `ageMs`, the age of the last call on a monotonic clock (`Instant`), never a header, argument or token.
`recorder` (the server's `seen`) counts the call first, then emits `bridge-activity`: at once when the call starts an
active window, otherwise at most every 250 ms (`EMIT_EVERY`), so an event can lag the count. `bridge_activity`
returns the full record aged to now; the popover reads it when it opens. The record carries the two windows,
`ACTIVE_SECS` (60) and `CONNECTED_SECS` (300) in `bridge.rs`, the only place they are set: `presenceOf` in
`presence.ts` reads them from the record. The frontend turns `ageMs` into a time on `performance.now()`, so a change
of the wall clock moves no state. The UI states are `active` (last call under 60 s ago), `connected` (under 300 s),
`idle` (older) and `none` (no call this session); the UI ticks the age on its own clock and never polls. The
indicator shows bridge calls only and cannot know whether the AI is thinking.

While `aiActive()`, `closeFileTab` hides a Claude tab instead of closing it (the x, Cmd-W, middle click and Close
all go through it): the tab stays in the list with `hidden: true`, out of the strip and out of `recent`, and
`AiHiddenStrip` shows it as a chip below the toolbar. A hidden tab is never the next active tab, and a note in one
stops being the note in the editor. Opening the file by any path shows it again. `closeFileTab(path, true)` closes
anyway, with the usual save and unsaved-note question: the chip's x (always shown, "Close anyway") and Option-click
on a tab's x use it, so a busy AI never makes a tab impossible to close. At the 20-tab cap a hidden tab is closed
first, with a notice. A hidden tab is saved with the tabs and comes back as a chip, never as the active tab; hidden
tabs belong to their root, so another root's chips appear when that root is opened. Only bridge opens set
`source: 'claude'`; pinning the file clears it (and any hiding), after which the tab closes like any other.

## Screenshots

`task screenshot` renders `docs/screenshot.png` from the real UI and the fake project in `src/screenshot/fake.ts`
(needs Google Chrome). `SCENE=notes|search|diff|pins|light|create|reopen|tabs|doctabs|git|fetcherror|authdialog|repos|float|balance|maximize|minimums|dragover|dragover-light|ops|hidden|popups|files-drag|files-menu|files-conflict|files-settings|files-settings-light|files-toast|web|web-down|web-settings|panectl bash scripts/screenshot.sh <out.png>` renders
other states (`web` needs a page served on 127.0.0.1:8080, see `docs/WEB-PANES.md`; `panectl`: the AI's split pane with a highlight, a span and note, a box, a label and an arrow). Sample data is fictional by design; never put real paths or file names in it.

## Gotchas

- `tauri dev` and the installed app have different WebView storage, so dev layout and root do
  not carry over to the installed app.
- The asset protocol serves the previewed images, video and audio straight from disk, and only those (see "What the
  window loads from disk"). Tauri picks its MIME type from the name for text types, so a file is checked with the same
  function before it is added. `tauri.conf.json` sets a CSP for the app window (none in dev); a navigation guard in
  `lib.rs` keeps the window and its frames on the app, the PDF frame and the web pane addresses.
- Markdown images on the web (`http://`, `https://`, `//`) render as a "click to load" button in `MarkdownView`,
  per image and not remembered; `remoteImageUrl` in `src/lib/remoteImage.ts` decides what counts as remote. A
  clicked image is fetched over https, because `img-src` allows `https:` and not `http:`. The tradeoff: once
  clicked, the image host sees the request (no referrer is sent), and an http-only host does not load. Every
  other src (relative, asset, data) is passed through unchanged.
- The watcher ignores `node_modules`, `target` and `.git` internals, except `.git/HEAD`, `.git/refs/`,
  `.git/packed-refs`, `.git/FETCH_HEAD` and `.git/config`, so branch moves, fetches and remote changes refresh the git panes.
- Tree shortcuts work only while the tree has focus and no text field does: Cmd-A, F2 or Enter (rename), Delete or
  Cmd-Backspace (Trash), Esc; Cmd-Up goes up a level with focus on the tree, the `..` row or the breadcrumb row's buttons (not in a text field or the breadcrumb's `…` menu), never to home, a folder above it, `/` or `/Volumes` (`canClimbTo` in `lib/crumbs.ts`); Cmd-X/C/V arrive as DOM `cut`/`copy`/`paste` events (the tree also accepts `beforecopy` and friends so
  WebKit enables the Edit menu items). Cmd-Z and Cmd-Shift-Z undo file operations anywhere outside a text field. The Edit menu's
  Undo, Redo and Select All are swapped at launch (with Close Tab, in `closeTab.ts`) for items that send a focused text field
  `execCommand` and everything else to the tree; a key press that reaches both handlers runs once.
- Preview zoom is set from the Preview pane only. Text previews (code, Markdown, CSV, hex, and a `.pdf` shown as text) share
  one font size, 8 to 40 px, set through `--preview-font` on `TextZoom`; the styles size from it, so text reflows and is never
  transformed. When the size changes, the text at the top stays at the top (`useKeepReadingPosition`, scaling the scroll
  position by the content's growth), and other tabs' saved positions scale with it. Images and video are sized, not
  transformed: a plain wheel zooms at the pointer (1% to 3200% of the file's pixels), Cmd or Ctrl with the wheel (or a pinch)
  zooms faster, Shift alone pans and Shift with Cmd or Ctrl zooms. A file zoomed past the pane pans by dragging, on a video only
  above its 48 px controls strip; a press that moves less than 3 px stays a click. The position is clamped so the file never
  leaves the pane, and a file too large to fit at 1% pans from Fit. A file without a pixel size (an SVG without width and
  height) has no 100% button. A file shown for the first time starts at its type's saved zoom (Fit at first); every change
  is saved as that type's zoom, and a zoom reached from Fit is saved as the scale it shows, so the next file opens at that
  share of its own pixels. A file keeps its own zoom while its tab is open or it is shown. Preview settings are written
  250 ms after the last change (and on `pagehide`), and not at all when nothing changed. Cmd-+ (or Cmd-=), Cmd-- and Cmd-0
  act only while focus is in the Preview pane and not in a text field (the native menu has no zoom items and webview zoom
  hotkeys are off, so nothing else takes them). PDF keeps its embedded viewer's own zoom. Audio, quick look and the note
  editor do not zoom, and while a Diff tab shows (the owner's comparison or one the AI asked for) the zoom controls, keys and
  wheel are off. A split pane the AI opened shows text at the same font size but has no zoom controls, keys or wheel of its
  own, and its images and video do not zoom.
- Stacking scale (`--z-*` in `styles.css`): dock < popups < modals < overlay. `.dock-layer` isolates dockview, so its sashes
  and floating groups stay under toolbar popups, the tree's context menu (portalled to `body`), the toast, the conflict and
  sign-in dialogs, and Quick Look. Give anything new a `--z-*` value, not a raw number.
- Claude cannot capture the screen, but it can look at the UI: run a `SCENE=...` screenshot and read the PNG.
- Markdown link details (`resolveLink`): the path part is percent-decoded once, then `.`, `..` and repeated slashes
  collapse; a query is dropped; `#L42`, `#L42-L50` and `#L42-50` jump to line 42 through `jumpTo` (the Markdown
  viewer switches to Source for it); any other fragment is a heading. A bare `file.ts:42` or `notes:v2.md` reads as a
  scheme and does nothing; `./file.ts:42` is a file named `file.ts:42`. `%23` and `%3F` are `#` and `?` in a name.
  Backslashes have no meaning. `file:` links need an empty or `localhost` host. Heading ids are GitHub's slug with
  the `user-content-` prefix, so a heading never takes an app id; footnotes use `footnote-` (`clobberPrefix`), so
  `# fn-1` never shares a footnote's id, and a footnote reference keeps its id for its back link. `#x` finds
  `user-content-x` inside its own preview only; `#top` with no such heading goes to the top. A line or heading
  request (`jumpTo`, `anchorTo`) is set before the open, so `useTabScroll` does not put back the tab's saved scroll
  (`restoresScroll` in `tabs.ts`); a heading in another Markdown file waits in `anchorTo` until that file's preview
  mounts. No line is asked of a picture, video, audio, PDF or table, which never show numbered lines;
  `dropLinkRequests` clears a request the view cannot use (a refused open, a binary file, a load error, Markdown in
  Source mode). Links work the same in every view that renders Markdown (the Preview pane, the AI's split pane, Quick
  Look and the note preview); a Diff tab renders no Markdown. A link that fails shows a tab notice and keeps no broken style.
- Tabs are keyed by the path they were opened with. The bridge sends canonical paths and the tree sends the path it
  lists, so a file the tree reaches through a symlinked folder inside the root can have two tabs, one per path.
