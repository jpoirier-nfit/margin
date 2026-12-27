# Margin plan

Status as of 2026-12-18. Phases ship in order; each leaves the app runnable. "Built" means built and tested on
the `integration/NO-JIRA-next-build` branch; `main`, which the installed app follows, holds P0 to P3 and self-update.

| phase | scope | status |
|---|---|---|
| P0 shell | dockview panes (drag, split, resize, reopen), saved layout, reset, root bar | built |
| panes | the View menu hides and shows every pane, Files and Preview included (these have no X), and an AI open, diff or split brings a hidden Preview back; extra files panes (views) with their own tree state, tabs titled by path in `~` form, a "+" menu and Cmd-T, an options menu for Browse, recent roots and filters, float and dock, balance, snap and minimum sizes, one stacking scale (dock < popups < modals < overlay) | built |
| window state | window position, size, maximized and fullscreen restored on launch (`tauri-plugin-window-state`) | built |
| P1 file tree | lazy tree, change root (type, browse, recent roots), git badges, `.gitignore` toggle | built |
| hide system files | `.DS_Store`, `__pycache__` and similar left out of the files tree (or dimmed there with "Show hidden files in the tree"), recents, changes, search and the bridge's lists; categories and custom patterns in the View menu, the tree switch in the Files options menu | built |
| P2 viewer | code (highlight + line numbers), markdown (rendered/source), image, video, audio, PDF, CSV/TSV table, JSON, hex for binary | built |
| tabs | preview tab strip: italic preview tabs, double click keeps a file, cap of 20, per root and restored on launch, Cmd-W; Cmd-Shift-T and the menu's Reopen Closed Tab bring back closed tabs and split panes, newest first, for the session; tabs Claude opened are marked (`source: 'claude'`), note tabs show edit mode | built |
| P3 recent edits | live list from the fs watcher; sort by name, folder, type, size, modified; windows 15 min to all time; path filter; git-changes filter | built |
| self-update | LaunchAgent follows local `main`, builds, runs `task check`, swaps the app, restarts, restores state; rollback | built, agent not loaded |
| P4 git compare | compare bar with labelled base/compare pickers, since-fork or exact mode, plain-English summary, changed-files list, inline and side-by-side diffs, mark reviewed, branches pane, fetch and auto-sync, failed fetches explained with a backoff per kind | built |
| git sign-in | remotes that need a login: env token, `gh`, a 1Password item or the 1Password SSH agent, for approved hosts only; from the View menu, Settings or a failed fetch | built |
| P5 search | toolbar search box: fuzzy file names and file contents, regex and case options, jump to the matching line | built |
| pins | per-root pinned files, Cmd-1 to Cmd-9 | built |
| notes | create folders and .md/.txt notes, edit with autosave, drafts and conflict handling | built |
| bridge | Claude MCP bridge on 127.0.0.1: read state, read a text file, open or focus a file, list notes; never writes | built |
| AI eyes and hands | the bridge reads tabs and panes (who opened each, focused, visible, hidden), the Changes comparison and the owner's selection (in memory, 8 KiB); display actions open a diff (an AI base stays on its diff tab), split a file beside the preview (at most 3 split panes) and close a tab the AI opened, at most 60 a minute, in the background while a note is in the editor, never closing the owner's tabs for room; results are requests the AI confirms with `margin_get_state`; no write path | built |
| AI presence | toolbar indicator from authenticated bridge calls (active within 60 s, connected within 5 min, idle, not connected) with a popover; the AI tab mark clears on pin; closing an AI tab while the AI is active hides it into a "Hidden AI tabs" chip (its x, or Option-click on the tab x, closes anyway), saved and restored as a chip | built |
| P6 extras | back/forward, quick look, light theme, shortcuts list | built; multi-root, per-file edit timeline and a review notes pad are not started |
| file operations | move (drag and drop, cut and paste), copy and duplicate, rename, new folder, new file (any type is an opt-in setting), move to Trash, session undo/redo with a toast, a conflict dialog, a Settings popup with a master switch; only in an open root that is not home, above it or a system folder; the bridge gets none of it | built |
| performance | changes list renders only visible rows, recent files fetched per window, git refreshes coalesced, blocking work off the async runtime, no syntax highlighting above 256 KB | built |
| P7 releases | Cut release (Actions tab) takes a major, minor or patch bump (or `current` for the version already in the files), checks `main`, commits the bump to `main` (only while `main` has no branch protection requiring pull requests), tags it and builds a universal .dmg and its `.sha256` into a draft Release, also built for a pushed version tag; `task bump-version` sets every version file by hand; publishing stays by hand | built; a Homebrew cask and Developer ID signing are not started |
| release updates | a downloaded build's Check for update reads the latest published release, asks before installing, checks the .dmg's checksum and the app inside, swaps it in atomically, keeps the previous copy and restarts | built |

## Open decisions

- P7: whether to pay for an Apple Developer ID ($99/yr). Without it the app is ad-hoc signed and each new
  user has to right-click, Open once; with it, installs and updates are silent. Which GitHub account or org hosts the repo.
- P7: whether Cut release needs a second approval: a `release` environment with required reviewers on the
  `tag` job, which only holds together with a tag ruleset restricting who can create `v*` tags and branch
  protection on `main` (owner actions in the repository settings; none used today). Branch protection that
  requires pull requests on `main` also blocks Cut release's bump commit.
- P7: the local LaunchAgent updater (follows `main`, for the author's machine) and the release updater
  (follows published Releases, for downloaded copies) are separate paths; a build with a local checkout uses
  the first.

- Name (placeholder: Margin).
- Whether the Claude hook in P6 should reuse `file-deck`'s touched-file records or watch the tree only.
- Whether P4 snapshots are stored on disk (in app support) or kept as git-only comparisons.

## Known gaps

- Quick-look previews for Office files are not wired; those open as hex or a metadata card.
- The tree and recent list are not virtualised (the changes list is); the recent list caps rendering at 2,000 rows.
- JSON is pretty-printed, not collapsible.
- Claude checks layout through the rendered `SCENE=...` screenshots only; live-window behaviour (native menus, real
  drags, focus, window resizing) needs a look from the owner.
