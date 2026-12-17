---
name: ship-change
description: Make a change to Margin and get it into the running app. Use when the owner asks for a change to Margin, or says ship, deploy, or update the installed app.
---

# Ship a change to Margin

The owner often has the app open while asking for changes. Make the change visible fast, and ship it
only on his word.

1. **Make the change on a branch** (`feat/NO-JIRA-<desc>` or similar), never on `main`.
2. **Show it live.** If `task dev` is running, a frontend edit is already in the open window; say
   what to look at. Check `pgrep -f 'target/debug/margin'`. If it is not running, start it in the
   background with `task dev` and say so. Rust edits take 30 to 90 seconds to relaunch.
3. **Gate it.** Run `task check` (typecheck, clippy, frontend and Rust tests). Add or update a
   test for any logic you changed. Do not ship on a red check.
4. **Stop and ask.** Tell the owner what changed and what to look at. Shipping is separate from making.
5. **Ship only when the owner says so.** Merge the branch into local `main` with a fast-forward
   (`git -C <repo> merge --ff-only <branch>`), after naming the repo and branch you are merging.
   If the LaunchAgent is loaded (`task agent:status`), the installed app rebuilds and restarts by
   itself; the build takes a few minutes. If it is not loaded, run `task install` to build and
   install once.
6. **Confirm.** Read `task agent:status` or `~/Library/Application Support/Margin/update-status.json`
   until the state is `ok` for the new revision, or report the failure text. `task rollback`
   undoes a bad update.
