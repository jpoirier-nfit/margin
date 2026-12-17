# Margin plan

Status as of 2026-12-17. Phases ship in order; each leaves the app runnable.

| phase | scope | status |
|---|---|---|
| P0 shell | dockview panes (drag, split, resize, close, reopen), saved layout, reset, root bar | built |
| P1 file tree | lazy tree, change root (type, browse, recent roots), git badges, `.gitignore` toggle | built |
| P2 viewer | code (highlight + line numbers), markdown (rendered/source), image, video, audio, PDF, CSV/TSV table, JSON, hex for binary | built |
| P3 recent edits | live list from the fs watcher; sort by name, folder, type, size, modified; windows 15 min to all time; path filter; git-changes filter | built |
| self-update | LaunchAgent follows local `main`, builds, runs `task check`, swaps the app, restarts, restores state; rollback | built, agent not loaded |
| P4 diffs | inline and side-by-side against HEAD, against last viewed, against a snapshot; reviewed marks; next/previous change | not started |
| P5 global search | fuzzy filenames plus ripgrep contents, snippets, filters, jump to match | not started |
| P6 extras | multi-root, tabs and pinned files, back/forward, quick look on space, per-file edit timeline, review notes pad, light theme, a Claude hook that feeds touched files into the recent pane | not started |
| P7 releases | push to GitHub; a tag builds a universal (Apple silicon + Intel) `.dmg`/`.app` in GitHub Actions and attaches it to a Release; in-app updates for everyone else via the Tauri updater plugin (signed `latest.json` on the Release); a Homebrew cask in a tap for `brew install --cask`; Developer ID signing and notarization so Gatekeeper does not warn | not started |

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
