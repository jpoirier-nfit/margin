# Margin

A read-only review app for macOS: look at files and at what AI workflows changed. It never edits
the trees it shows. Tauri 2 (Rust backend) + React/TypeScript frontend. Solo project.

The plan and phase status are in `docs/PLAN.md`. Read it before adding a feature.

## Layout

| path | what |
|---|---|
| `src/App.tsx` | toolbar, root picker, dockview pane layout (saved to localStorage) |
| `src/panes/` | `TreePane`, `ViewerPane`, `RecentPane`; each is one dockview panel |
| `src/panes/NoteEditor.tsx` | the `.md`/`.txt` editor with autosave and conflict handling |
| `src/screenshot/` | fake project and mocks used by `task screenshot` to render the README image |
| `src/lib/store.ts` | the one app store (root, selection, git map, fs-change tick), persisted to localStorage |
| `src/lib/api.ts` | typed wrappers over every Tauri command |
| `src/lib/fileKind.ts` | extension to viewer mapping, csv parser, formatters (unit tested) |
| `src/UpdateBar.tsx` | shows self-update progress; hidden in dev mode |
| `src-tauri/src/fs_ops.rs` | filesystem queries (unit tested, read-only) |
| `src-tauri/src/git_ops.rs` | git info, compare, diff and fetch (read-only; fetch updates remote refs only) |
| `src-tauri/src/notes_ops.rs` | the only writes: create folder, create note, save note |
| `src-tauri/src/lib.rs` | Tauri commands, the fs watcher, updater status commands |
| `scripts/` | self-update pipeline (see below) |

## Rules

- **Reviewing is read-only.** The only code that writes to disk is `src-tauri/src/notes_ops.rs`: create a
  folder, create a note, save a note. Notes are `.md`, `.markdown` and `.txt` only; saves are atomic, never
  overwrite on create, refuse a file that changed on disk, and stay inside the root (symlinks included).
  Code and every other file type stay read-only. Margin is not a code editor: do not add syntax-highlighted
  editing, rename or delete without the owner asking.
- A new filesystem or git query goes in `fs_ops.rs` with a test, then a thin command in `lib.rs`,
  then a wrapper in `api.ts`. Tauri commands that do I/O are `async` so they stay off the main thread.
- Panes read shared state through `useApp()`; they do not talk to each other directly.
- `isNote` in `fileKind.ts` and `is_note_path` in `notes_ops.rs` must list the same extensions.
- A new file type is one line in `fileKind.ts` plus a case in `ViewerPane.tsx`.
- Persisted store keys live in `PERSISTED` in `store.ts`. Renaming or reshaping one needs a new
  storage key version, or old saved state breaks the app on launch.
- Run `task check` before calling a change done. It is the same gate the auto-updater applies.

## Running and shipping a change

- `task dev` runs the app with hot reload. A frontend edit shows in the open window within about a
  second and keeps state. A Rust edit recompiles (30 to 90 seconds) and relaunches the window.
- The installed app is `~/Applications/Margin.app`. A LaunchAgent (`task agent:install`, loaded
  only when the owner asks) watches this repo's `main` branch: when it moves, `scripts/auto-update.sh`
  builds the committed tree, runs `task check`, swaps the app and restarts it. Layout, root and
  selection are restored from localStorage. A failed build leaves the running version alone and
  the app shows "Update failed".
- Shipping to the installed app = merging to local `main`. Do that only when the owner says to ship.
  Work happens on a branch; `main` is what the installed app follows. Use the `ship-change` skill.
- `task rollback` restores the previous installed build. `task agent:status` shows updater state.
- State files live in `~/Library/Application Support/Margin/`; the build cache is
  `~/Library/Caches/margin-build/`.

## Gotchas

- `tauri dev` and the installed app have different WebView storage, so dev layout and root do
  not carry over to the installed app.
- The asset protocol serves images, video, audio and PDF straight from disk
  (`app.security.assetProtocol.scope` is `**`). Do not widen what the app does with those paths.
- The watcher ignores `.git`, `node_modules` and `target` paths.
- Screen capture is not available to Claude in this environment, so verify UI by tests and by
  asking the owner to look; do not claim a visual result you have not seen.
