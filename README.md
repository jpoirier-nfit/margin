<h1 align="center">Margin</h1>

<p align="center"><strong>See exactly what changed. Skip the editor.</strong></p>

<p align="center">
  <img src="docs/screenshot.png" alt="Margin showing a project's files, a side-by-side look at what changed in one file, the most recently edited files, and a list of every change since the last release" width="900">
</p>

---

## Your AI just touched 40 files. Now what?

Code editors are built for *writing*. A lot of work now looks different: you ask an AI to do something,
step away, and come back to a pile of changes. You don't need a cursor. You need a clear view of what happened.

**Margin is a calm place to look.** Point it at any folder and it shows you what's in there and, more
importantly, what just changed. It never edits your code or any other file you're reviewing; it writes only the notes you
edit and the tidying you ask for, so looking can't break anything.

## What you get

**Everything that just changed, newest first.**
A live list of the files touched most recently. Sort it by time, name, size or type. Narrow it to the last
15 minutes or the last week. It updates the moment a file changes.

**See exactly what changed, and what you're comparing.**
Pick any two versions (two branches, a release, last week, or your unsaved work) and Margin shows every file that
differs, with a plain-English line at the top that says what is being compared with what. Open any file for a
side-by-side or inline view and jump from change to change. One click on
*Update from remote* fetches what's new on GitHub (or turn on auto-sync), so you can see it before you pull. If a
remote needs a login, *Git sign-in* (in View or Settings) uses the GitHub CLI, 1Password or your SSH agent, for
the hosts you approve. A repository whose own settings would run a program during a fetch is not fetched from Margin.

**See what changed since you last looked.**
Open a text file you have looked at before, or keep one open while it is rewritten, and a thin bar marks the lines that
are new or different, with no git needed. Click *N changes* to go from one to the next. When more than half of the file
changed it says *Mostly new* instead of marking the lines. A small red arrow shows where something was removed; hover it
to read the removed text. The marks stay, and later changes add to them, until you press *Seen* or Space. Tables show
only the line counts, or *Mostly new*, and files over 20,000 lines are not tracked.
Margin saves a short fingerprint of each line, not the text, so text removed while Margin was closed cannot be shown.

**A preview for nearly anything.**
Code with colour and line numbers. Markdown, nicely formatted. Pictures. Videos you can play. Audio. PDFs.
Spreadsheets as real tables. Even files that aren't text. Make text larger or smaller with the - and + in the
preview's header, Cmd-+ and Cmd--, or Cmd-scroll; the text reflows and Margin keeps the size. Scroll or pinch on
a picture or video to zoom in where the pointer is, Shift-scroll or drag to move around a zoomed one (on a video,
drag above its controls), and pick *Fit* or *100%*. An SVG opens as wide as the pane.
In Markdown, a link to another file in the open folder opens it in Margin (`#L42` lands on that line), a
`#heading` link scrolls to the heading, and a web link opens in your browser.

**Search everything.**
One search box finds a file by name or by what's written inside it. Click a result and you land on the exact line.
To find text in the file you are reading, click in the preview and press Cmd-F (source and rendered Markdown).

<p align="center">
  <img src="docs/screenshot-search.png" alt="Margin searching for the word header across file names and file contents" width="780">
</p>

**Keep your notes next to the work.**
Make folders and notes right where you're looking, with a live preview as you type. Notes are plain text and
Markdown only, and Margin saves as you go. It is deliberately not a code editor.

<p align="center">
  <img src="docs/screenshot-notes.png" alt="Margin's note editor with the writing on the left and the formatted preview on the right" width="780">
</p>

**Pin the files you keep coming back to.**
Pin as many as you like and switch between them in one click, or with Cmd-1, Cmd-2 and so on. Go back and forward
through what you've looked at, with the arrows or a two-finger swipe over the preview: right for back, left for forward,
from the edge of wide content. Pull down from the very top of a file, once it has stopped scrolling, to close it as
Cmd-W does; Cmd-Shift-T brings it back. A label says what will happen, and nothing happens until you let go. A split pane
closes the same way, but shows only its one file. Sideways swipes follow macOS's *Swipe between pages* setting. Pictures
and videos zoom instead of closing, and swipes do not work over a PDF. Or press Shift-Space for a quick look at anything.
That key, and Space, which clears change marks, can be changed under *Settings > Keybinds*.

**Going up a directory.**
Each Files pane shows its folder's path above the tree, with `~` for your home folder. Click a folder in the path
to open it in that pane. The up arrow, the `..` row at the top of the tree and Cmd-Up open the folder above. Going
up never opens your home folder, a folder above it, `/` or `/Volumes`; those show in the path as text, so going up
stops at the first folder inside your home folder. Back (Cmd-[) returns to where you were.

**Tidy up as you go.**
Drag files into folders, rename, copy or move them to the Trash, and take any of it back with Cmd-Z. Turn any of
it off in *Settings*. Margin changes files only inside a folder you open, never with your home folder or a system
folder as the root.

**Works with Claude.**
One click on *Connect AI agent* gives Claude Code a way to see what you have open and selected, read any text
file in the open folder (files like `.env` included), and bring up a file, a diff or a side-by-side pane for you. It
can change what Margin shows, never a file. When it connects, Margin tells it to show you files and diffs here
instead of pasting them into the chat, unless you ask otherwise, and *Settings > For AI agents* copies the same
guidance as a prompt for Claude Code or any agent that can add an MCP server.

**Several views of your folders.**
Each Files tab is a view with its own folder, titled with its path (`~/code`, `~/code/harbor-app`). The *+* at
the end of the tabs makes a new view here (Cmd-T), opens another folder (Cmd-O) or one of your recent roots. With
file operations on (*Settings*), you can also drag a folder from the tree onto the tabs. The *...* button next to
the folder box holds *Browse...*, recent roots and the filters (respect `.gitignore`, hide system files, show
hidden files in the tree), which apply to every view.

**Your local tools beside your files.**
Bookmark a page served on your own machine (http or https on 127.0.0.1 or localhost) in *Settings* and
open it in a web pane: a dashboard, a build status page, a docs preview. The page runs sandboxed: it cannot call
Margin, read your files or reach the Claude bridge, and cannot leave those addresses. Lock a bookmark to keep its pane open.
How to write one: [docs/WEB-PANES.md](docs/WEB-PANES.md).

**Yours to arrange.**
Drag the panels wherever you like, split them, resize them, float them, close the extras you don't need. Drag
a file's tab onto the right or bottom half of the preview to move that file, read-only, beside it (hold Option as
you drop to keep its tab too); drag that pane's tab back onto the preview or its tabs to return it, or onto another pane to move it. The *View* menu hides and shows the main panels, Files and Preview included; a hidden Preview comes back when Claude shows you
something. Clutter like `.DS_Store` is kept out of the file tree and your lists (or shown dimmed in the tree, if you
prefer). Dark and light themes. *Settings* opens as a search box over the window: type a word to see only the settings that match, move with Up and Down, change one with Return, close with Esc.
Margin remembers your layout, your open files and its window.

## Get it

1. Download the latest **Margin.dmg** from the [Releases page](https://github.com/jpoirier-nfit/margin/releases).
2. Open it and drag **Margin** into your Applications folder.
3. The first time, open Margin; macOS blocks it because Margin isn't signed with a paid Apple certificate
   yet. Go to **System Settings > Privacy & Security**, click **Open Anyway** next to Margin, and confirm
   with your password. You only do this once.

Works on macOS 12 or later, Apple silicon or Intel.

### Updating

Click **Check for update** in *Settings > Updates*. A dot on *Settings* means a check found an update you have not
installed yet. Margin asks GitHub for the latest published release and, if it is
newer, shows the version with a link to its release notes and asks before installing anything. When you click
**Install**, it downloads the .dmg, checks it against the checksum published with it, replaces the copy you are
running, saves your open notes and restarts. If a step fails, the copy you have stays as it was; in the rare
case that the new copy is already in place and the old one cannot be kept, the message says where the old
copy is. The copy it replaced is kept in `~/Library/Application Support/Margin/previous/Margin.app`: to go
back, quit Margin and move that over Margin in Applications.

A connected AI can start the same check with the `margin_check_for_updates` tool (at most 60 display actions a
minute, shared with the other display tools). It only runs Check for update and shows the same dialog; nothing
is downloaded or installed until you click **Install**. A copy built from a local checkout ignores the request
and says so under the toolbar, because its check builds and installs `main` without asking.

Margin must be in a folder you can write to (your Applications folder on an admin account), not on the .dmg
or another disk under `/Volumes/`. If macOS refuses the replacement, allow Margin under **System Settings >
Privacy & Security > App Management**, or install the new .dmg by hand. Releases are not notarized by Apple,
and the checksum only proves the download arrived whole, not who made it.

### Connect AI agent (optional)

Click **Connect AI agent** in the toolbar (once an agent has connected, click the AI status there first), then paste what it copied into a terminal. Claude Code can then see
what you have open in Margin, read text files in the open folder, and ask it to show you a file or a diff. The connection stays on your Mac and needs the
token stored in `~/Library/Application Support/Margin/`. If Margin ever says the Claude connection moved, click **Connect AI agent**
and paste again.

*Settings > For AI agents > Copy agent prompt* copies a prompt to paste to an AI agent: how to connect, and how to
use Margin as its display. It holds no token and no path. An agent without Margin's tools is told to say so and
ask you to connect it.

### Working with an AI

- **The indicator.** The toolbar says *AI active* (Claude called Margin in the last minute), *AI connected* (in the
  last five minutes) or *AI idle* (longer ago), with how long ago the last command was: *AI idle · 16m*. With no call
  since Margin started it reads *Connect AI agent*. Click it for the full line, *Connect AI agent*, the bridge address,
  the last command, its time and the number of calls this session. It shows calls to Margin's bridge and nothing else: it cannot know whether the AI
  is thinking, working somewhere else or waiting for you. A call counts only with the token, so a web page poking at
  the port never lights it.
- **The origin icon.** A file Claude opened in Margin gets a small spark on its tab, labelled "Opened by the AI".
  Files you open yourself never get it. Pin the file and the spark goes: the tab is yours from then on.
- **Why the x hides an AI tab while the AI is active.** So you do not pull a file out from under Claude mid-task:
  while the AI is active, closing a tab it opened (the x, Cmd-W or Close) hides it into a chip under *Hidden AI
  tabs* in the menu of the AI status button, which says how many are hidden. Click the chip to get the tab back. To close it anyway, click the chip's x, or
  Option-click the tab's x. Once the AI has gone a minute without a call, closing works as usual. Hidden tabs are
  kept when Margin quits and come back as chips; when the tab limit is reached, a hidden tab makes room first. Your
  own tabs always close.
- **What Claude can see.** Your open tabs and panes (which one you are looking at, which ones it opened, which ones
  you hid), the comparison in the Changes pane, and the text you have selected in the preview or a split pane, with
  its file and line numbers. Only the first 8 KB of a selection is passed on. The selection stays in Margin's memory
  while it is on screen: it is never saved or logged, and it is gone once you switch files or close the tab. A plain
  click on a line, in rendered Markdown or a source view, puts a small marker there; Claude sees its file and line, and
  it goes away the same way.
- **Pictures of your panes.** Claude can take a picture of any pane on screen in Margin, web panes included, to see what
  you see. It cannot click, type or scroll in your panes, and it never captures another app's window or the rest of the
  screen. A pane behind another tab is not captured, and nothing is while a dialog such as Git sign-in is open. A
  floating pane or a menu over the pane is in the picture. To stop it, turn off *Settings > What the AI sees > Let the
  AI see my panels*; Claude can then take pictures only of the panes it opened itself.
- **What Claude can do.** Only change what Margin shows: open a file in a tab, open a file's diff (against the
  Changes pane's base, or against a base it names, on that diff tab only: your Changes pane keeps its own), open a
  file in a pane to the right of or below the preview (at most three), and close a tab or pane it opened itself. It
  never writes, moves or deletes a file, never closes a tab you opened or pinned, not even to make room when your
  tabs fill all 20 places (it is told no instead), and never closes a note with unsaved edits or the note you have
  open in the editor. Every tab and pane it
  opens carries the spark. While a note is open in the editor, what it opens goes to the background so your note
  keeps the keyboard; *N waiting* in the toolbar lists those files, newest first, until you look at them or close
  them. It is limited to 60 of these actions a minute. You can close anything it opened, the usual
  way, and a file you open yourself (double-click it, or its tab) becomes yours, spark gone.
- **Pointing at things in its own pane.** In a pane Claude opened beside the preview, and nowhere else, it can
  scroll, highlight lines or part of a line with a short note, and draw arrows, boxes, underlines, freehand lines and
  text labels over the file, then read back what the pane shows: the visible lines, the scroll position, its
  highlights and drawings, and whether the file changed since the pane loaded it. These marks are only on screen.
  They are never saved, and they go when you close the pane. When a file reloads without the lines a mark was on, the
  mark is dropped and Claude is told. In rendered Markdown a highlight tints the whole block that holds the line (a
  paragraph, list item, heading, table or code block), in one colour, with its note above the text. Other marks on lines
  show only where the pane shows the file's own lines: in rendered Markdown (click Source to see them), a table or a hex
  view they are kept but not drawn, and Claude is told; in a table or hex view that goes for highlights too. Marks
  placed on the pane itself always show. You can still scroll the pane yourself, and Claude is told when you do. It is
  limited to 600 of these pane actions a minute, counted apart from the 60 above.

---

<sub>Built with Tauri, React and Rust. Curious how it works or want to help? See
[CLAUDE.md](CLAUDE.md) and [docs/PLAN.md](docs/PLAN.md). For maintainers: merge to main, then run Cut release
in the Actions tab and pick a bump (major, minor, patch, or current to release the version the files already
say); it commits the bump to main, tags it and builds a draft release. Review the draft and publish it. Details
are under Releasing in CLAUDE.md.</sub>

License: MIT. If you use or redistribute it, keep the copyright notice.
