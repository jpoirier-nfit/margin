# Windows build: what it takes

A reading study of v0.5.1 (A-0584). No code changed and nothing was compiled or run on Windows. Line numbers are for
the commit this file was added on. **[check]** marks behaviour expected from how Windows, WebView2, git or Tauri work,
not shown by this repository; test it before relying on it.

**Short answer:** the Rust backend does not compile for Windows today. Once it does, the window would refuse to load
its own page, and most path handling would be wrong. The installer and updater come after that.

Already in place: a Windows icon (`src-tauri/tauri.conf.json:44`) and no console window in release (`src-tauri/src/main.rs:2`).

## A. Stops the compile (paths under `src-tauri/src/`)

`libc` is a dependency on macOS only (`src-tauri/Cargo.toml:40-42`), but ungated code uses it and `std::os::unix`.

| Where | What | Windows needs |
|---|---|---|
| `bridge.rs:978-981` | `O_NONBLOCK`, `O_NOFOLLOW` in `open_regular` | an open that does not follow a reparse point, then the same file-type check |
| `bridge.rs:1185`, `:1194` | mode `0600` on `bridge.json` (holds the token) | a per-user folder and its ACL |
| `file_ops.rs:495` | copies a symlink with the unix call | file and folder symlinks are separate calls and may need a privilege [check] |
| `file_ops.rs:528-533`, `:688-689` | unix mode bits in `make_writable`; `dev`/`ino` in `same_file` | clear the read-only attribute; another file identity |
| `git_auth.rs:192-193` | unix socket test | see C, SSH agent |
| `pane_control.rs:824-825` | `ino`/`ctime` in the change stamp | size and modified time, or a file id |
| `release_sys.rs:264-278`, `release_update.rs:433-436`, `:682-691`, `:817-821` | `getmntinfo`, `access`, `flock`, `renamex_np` | gate with the updater |

Tests also use unix-only calls without a gate, so `cargo test` will not compile either: for example `lib.rs:889`,
`file_ops.rs:711`, `bridge.rs:1492`, `:2023`, `git_ops.rs:1378`, `pane_control.rs:2454`, `preview.rs:237`. Clippy runs with
`-D warnings` (`.github/workflows/release.yml:110`), so code only macOS calls would fail it as unused:
`web_gesture.rs:25-29`, `pane_control.rs:777`.

## B. Compiles, but the app does not work

| Where | Problem on Windows |
|---|---|
| `lib.rs:567-573`, `:577`, `:583-589`, `:592-596` | The app page is only `tauri://localhost`. Tauri serves it from `http://tauri.localhost` on Windows [check], which the guard refuses; tests assert that at `lib.rs:859` |
| `lib.rs:585`, `tauri.conf.json:24`, `src/lib/previewAccess.ts:49` | PDF frames are allowed only as `margin-pdf:`; Windows uses `http://margin-pdf.localhost` [check] |
| `lib.rs:531-538`, `src/frameGuard.ts:2-4` | The web pane guard relies on WebKit reporting every frame's navigation. WebView2 may report only the main frame [check]: a security review, not a port |
| `lib.rs:396-397`, `:484-485` | State and cache folders are `$HOME/Library/...`. `HOME` is normally unset on Windows, which makes them relative to the working folder |
| `bridge.rs:1169` | The token is read from `/dev/urandom`, so a first start has no bridge. Fix the state folder first, or the token file lands in the working folder |
| `fs_ops.rs:99-106`, `:110`, `file_ops.rs:640`, `git_auth.rs:197` | Home comes from `HOME` and must start with `/`: `~` fails, and the home-folder guard is off |
| `fs_ops.rs:111-112`, `git_ops.rs:736`, `file_ops.rs:573` | `canonicalize` returns `\\?\C:\...`, which would reach the UI and `git -C` (`git_ops.rs:151`, `:161`) [check] |
| `fs_ops.rs:240-241` | Status keys join git's `/` paths to the top folder, so they will not match the tree's paths and badges vanish |
| `hidden.rs:184`, `search_ops.rs:80`, `lib.rs:600-609` | Split on `/` only: hidden folders, search ranking and the `.git`/`node_modules` watch filter miss `\` paths |
| `src/lib/crumbs.ts:29-33`, `tabs.ts:60`, `treeSelection.ts:37-39`, `treePanes.ts:35-37`, `search.ts:26-29`, `mdLinks.ts:36-46`, `gitPaths.ts:3`, `repoSelect.ts:14`, `store.ts:210` | The UI treats paths as `/` strings: no breadcrumb, wrong parents, names, "is inside" tests and Markdown links |

## C. Works partly or misbehaves

| Where | Problem on Windows |
|---|---|
| `file_ops.rs:143-146`, `:148-152` | Trash returns an error; Replace, cross-disk moves and undo of a copy depend on it. Undo also needs the item's Recycle Bin location |
| `file_ops.rs:436-442` | Exclusive rename falls back to check-then-rename, which can replace a file created in between |
| `file_ops.rs:618`, `notes_ops.rs:31` | The disk-root guard knows only `/`; names such as `CON`, `a?b` or a trailing dot pass |
| `git_ops.rs:131-139`, `git_auth.rs:202-204` | `PATH` is split and joined with `:`, which breaks on `C:\` and `;` |
| `git_ops.rs:693` | Stopping a fetch runs `kill`; without it the fetch is ended hard after 5 s and may leave lock files |
| `git_ops.rs:150`, `:160`, `git_auth.rs:207`; `git_ops.rs:28`, `:589` | Each call may flash a console window [check]. `/dev/null` is passed to git, probably handled by Git for Windows [check]; the one at `:28` keeps repository hooks off |
| `git_auth.rs:244-250` | The 1Password SSH agent is looked up as a macOS or Linux socket; Windows uses a named pipe [check] |
| `bridge.rs:1406-1410` | The "connect Claude" command is POSIX shell (`>/dev/null 2>&1;`), not PowerShell or cmd |
| `src/App.tsx:63`, `src/ToolbarExtras.tsx:12`, `src/lib/treeMenu.ts:106-117`, `viewMenus.ts:147`, `zoom.ts:130`, `crumbs.ts:99`, `src/panes/FindBar.tsx:9`, `TreePane.tsx:426` | Shortcuts need the Cmd key (`metaKey`, the Windows key there); most of them also refuse Ctrl |
| `src/lib/closeTab.ts:53-69`, `src/ToolbarExtras.tsx:61-81`, `src/lib/treeMenu.ts:86`, `src/SettingsMenu.tsx:18`, `src/styles.css:4`, `:67` | Rebuilds the macOS app menu, which differs on Windows [check]; text says Cmd, Finder and Trash; Apple fonts first |
| `web_gesture.rs:31-35`, `bridge.rs:1332`, `pane_control.rs:1126` | No mouse gestures over web pages and no pane snapshots; the snapshot tool already says so |

## D. Build, release and update

- **Bundle:** targets are `app` and `dmg` only (`tauri.conf.json:35-38`), so there is no Windows installer.
- **CI:** the build and test jobs use macOS runners (`pr-checks.yml:29`, `:89`, `:116`; `release.yml:35`). The release job
  builds Apple targets (`release.yml:100`, `:114`), starts a `.app` (`:125`) and accepts exactly one `.dmg` (`:168-172`).
- **Updater:** needs the universal `.dmg` (`release_update.rs:246`), `Info.plist` (`:370`), an `.app` around the program
  (`:397-406`), `hdiutil`, `ditto`, `codesign`, `xattr` (`release_sys.rs:229-253`), and `/bin/sh` with `open` (`:284-285`).
  Until replaced, Windows would offer an update it cannot install (`release_update.rs:528-530`).
- **Scripts:** the local updater is macOS-only (`scripts/agent.sh:37-53`, `install.sh:27-34`), as is `start-test.sh:33`.

## Slices, in order

| # | Slice | Done when | Needs |
|---|---|---|---|
| 1 | **Small:** one Rust module for the home, state and cache folders, replacing the `HOME` reads in B. macOS paths unchanged | unit tests cover macOS and Windows inputs | a Mac |
| 2 | Fix or gate everything in A, tests included; use a cross-platform random source; turn the updater off on Windows with a clear message | `cargo test` and clippy pass on both systems | Windows machine or hosted runner; perhaps a dependency |
| 3 | Add a Windows check job to `pr-checks.yml` (can land with 2) | the job is green on a pull request | hosted runner, a workflow change |
| 4 | App address, PDF address and web pane guard, with a security review | the window opens; a refused address stays refused | Windows machine |
| 5 | One path form between backend and UI, plus the `/` splits in B | tree, tabs, search, links and git badges work in a real repository | mostly a Mac; Windows machine to confirm |
| 6 | git `PATH`, console windows, stopping a fetch, SSH agent | fetch and sign-in work | Windows machine |
| 7 | Ctrl shortcuts, menu, wording, fonts, connect command | each shortcut tried by hand | Windows machine |
| 8 | Recycle Bin, exclusive rename, name rules | move, replace and undo work | Windows machine; perhaps a dependency |
| 9 | Installer, release job, then an updater | a clean PC installs and starts it | hosted runner, signing choice |

Slices 1 to 5 give a usable read-only preview if file operations stay off. A session doing slice 1 must be allowed
to run `cargo test`; this one was not.

## Choices for James

1. **How far:** a read-only preview (slices 1 to 5), or parity with the Mac app including updates?
2. **Test machine:** is there a Windows PC or virtual machine? A hosted runner can compile and start the app, but not
   judge how it feels. Which Windows versions, and is ARM64 wanted as well as x64?
3. **CI cost:** may pull requests use a GitHub-hosted Windows runner? The cost depends on repository and plan; not checked.
4. **Signing:** pay for a Windows certificate or signing service, or ship unsigned and accept SmartScreen warnings?
   Prices not checked. The Apple Developer ID question is already open (`docs/PLAN.md:33`).
5. **Installer and updates:** NSIS `.exe` or MSI, per user or per machine? Updates by Tauri's updater, our own, or a link to Releases?
6. **Dependencies:** may slices 2 and 8 add crates for Windows calls, random bytes and the Recycle Bin?
