# Margin plan

Status as of 2026-12-17. Phases ship in order; each leaves the app runnable.

| phase | scope | status |
|---|---|---|
| P0 shell | dockview panes (drag, split, resize, close, reopen), saved layout, reset, root bar | built |
| P1 file tree | lazy tree, change root (type, browse, recent roots), git badges, `.gitignore` toggle | built |
| P2 viewer | code (highlight + line numbers), markdown (rendered/source), image, video, audio, PDF, CSV/TSV table, JSON, hex for binary | built |
| P3 recent edits | live list from the fs watcher; sort by name, folder, type, size, modified; windows 15 min to all time; path filter; git-changes filter | built |
| self-update | LaunchAgent follows local `main`, builds, runs `task check`, swaps the app, restarts, restores state; rollback | built, agent not loaded |
| P4 git and diffs | compare bar with labelled base/compare pickers, since-fork or exact mode, plain-English summary, changed-files list, inline and side-by-side diffs, mark reviewed, branches pane, fetch and auto-sync | built |
| P5 global search | fuzzy file names and file contents, regex and case options, jump to the matching line | built |
| P6 extras | pinned files, back/forward, quick look, light theme, shortcuts list, notes (create folders and .md/.txt notes, edit with autosave), Claude MCP bridge | built; multi-root, per-file edit timeline and a review notes pad are not started |
| file operations | move (drag and drop, cut and paste), copy and duplicate, rename, new folder, new file (any type is an opt-in setting), move to Trash, session undo/redo, a Settings popup with a master switch; the bridge gets none of it | backend, undo model and settings model built; tree UI and Settings popup not started |
| P7 releases | GitHub Actions builds a universal .dmg on a version tag into a draft Release | built; in-app updates from Releases, a Homebrew cask and Developer ID signing are not started |

## Open decisions

- P7: whether to pay for an Apple Developer ID ($99/yr). Without it the app is ad-hoc signed and each new
  user has to right-click, Open once; with it, installs and updates are silent. Which GitHub account or org hosts the repo.
- P7: the local LaunchAgent updater (follows `main`, for the author's machine) and the public updater
  (follows Releases) are separate paths; the public one ships in the app only once P7 starts.

- Name (placeholder: Margin).
- Whether the Claude hook in P6 should reuse `file-deck`'s touched-file records or watch the tree only.
- Whether P4 snapshots are stored on disk (in app support) or kept as git-only comparisons.

## Known gaps

- Quick-look previews for Office files are not wired; those open as hex or a metadata card.
- The tree and recent list are not virtualised; the recent list caps rendering at 2,000 rows.
- JSON is pretty-printed, not collapsible.
- Visual layout has not been checked by Claude (no screen capture); it needs a look from the owner.
