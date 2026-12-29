# Web panes

A web pane shows a page served on your own machine, such as a dashboard, a build status page or a docs preview,
in a pane beside your files. You open it from a bookmark.

**Do not use a web pane as a full browser.** For security, connect only to local services and things you control. Use
your normal browser for everything else.

## Allowed addresses

A web pane shows only `http://` or `https://` addresses on one of two hosts, on any port:

- `127.0.0.1`
- `localhost`

WebKit does not let Margin's window frame an IPv6 literal such as `[::1]`, so that spelling is refused too; a server
that listens only on IPv6 is still reachable as `localhost`.

The address must be written exactly that way: lowercase scheme and host, a port from 1 to 65535 without leading
zeros, then any path, query and fragment. Margin refuses everything else, including:

- other schemes: `file:`, `javascript:`, `data:`, `blob:`, `about:`, `ws:`
- a user name or password, which can hide the real host (`http://127.0.0.1@example.com/`)
- hosts that only start like a local one (`http://localhost.example.com/`, `http://127.0.0.1.example.com/`)
- other spellings of a loopback address (`0x7f.1`, `2130706433`, `0177.0.0.1`, `127.1`, `[::ffff:127.0.0.1]`,
  `[::1]`, `[0:0:0:0:0:0:0:1]`) and a trailing dot (`localhost.`)
- uppercase, spaces, line breaks, control characters, backslashes and non-ASCII characters anywhere
- Margin's own address

Only these hosts are allowed because a web pane is for local tools. A page on the internet has no place inside a
review app, and a fixed list of literal addresses leaves no room for tricks that make a remote host look local.

One check decides this: `checkWebUrl` in `src/lib/webUrl.ts`. The backend applies the same rule
(`web_pane::check_url` in `src-tauri/src/web_pane.rs`), and both run the same table of cases
(`src/lib/webUrlCases.json`).

## What the page can and cannot do

The page runs in a sandboxed frame (`sandbox="allow-scripts allow-same-origin allow-forms"`,
`referrerpolicy="same-origin"`). Margin's address is never sent to the page as a referrer. The policy is not
`no-referrer`, because under it a form POST carries `Origin: null` and a server that checks Origin refuses it.

It can:

- run scripts, submit forms, and fetch from its own server, with cookies and storage of its own origin, as in a
  browser tab
- follow links and redirects that stay on the allowed addresses

It cannot:

- call Margin. Tauri puts its scripts and the key every command needs into Margin's own page only, so the frame has
  no `invoke`, no `__TAURI__` and no key, and its address is a different origin from Margin's window, so it cannot
  reach the window's scripts. WebKit still lets every frame post to the `ipc` message handler wry registers
  (`window.webkit.messageHandlers.ipc`); Tauri drops such a message for its missing key, and would refuse a command
  from the page's own address anyway, since no capability names a remote address. Tauri counts Margin's own schemes
  (`tauri:`, `margin-pdf:`) as local, which is why `margin-pdf:` sends nothing but PDF bytes and Margin's page refuses
  to run in a frame. Each dropped message prints the expected key to Margin's
  standard error. A page cannot read that output (it goes to the terminal running `task dev`, and nowhere for the
  installed app); the key is made at launch and stays the same until Margin quits.
- read your files. A frame never goes to Tauri's asset protocol (`asset:`), and that protocol serves only the
  image, video and audio files Margin has shown in a preview this session, one file at a time, by their real path; a
  file it would send as anything other than an image, video or audio type when it is shown is never added. The type
  is picked again on each request, so a shown file that is later rewritten with other contents can be sent as
  another type, such as `text/html`; it still cannot be put in a frame. The preview's PDF frame uses its own
  `margin-pdf:` address, which answers only PDFs Margin has shown, checks the bytes it sends start with `%PDF-` and
  sends them as `application/pdf` whatever the file is called. The PDF frame has no sandbox attribute (WebKit shows
  nothing in a sandboxed PDF frame); it sits inside a script-free wrapper whose policy (`frame-src margin-pdf://localhost`)
  lets it load no other address, so a link in a PDF to a web page or any other address is blocked and the preview
  stays. Neither ever serves Margin's own folder
  (`~/Library/Application Support/Margin`, where the bridge token is kept), and neither answers a page's own
  requests (`fetch`), which fail.
- reach the Claude bridge: the bridge token is never in the UI. The AI has no tool that opens, reads or drives a
  web pane.
- leave the allowed addresses: each navigation of the frame or a frame inside it, a redirect included, goes through
  Margin's check, and one that fails is cancelled with a notice in the pane. The check also lets a frame go to
  `margin-pdf:` (as above), `about:blank` and Margin's own page (`tauri://localhost`). A page can put Margin's page
  in a frame of its own. That frame has Margin's origin, so only Margin's own code could run there, and it refuses
  to (`src/frameGuard.ts`) and clears the frame.
- replace Margin's window, open popups or new windows, download files or show alert dialogs. If the window itself
  ever shows anything but Margin's page, Margin loads its page again.

What the page can still learn: it can name a file Margin has previewed in an image, media or PDF frame and see it
load, and so learn that you looked at it. It can embed the image or play the media; it cannot read their bytes. Use web
panes for servers you run and trust, as you would a browser tab on your own machine.

In dev mode (`task dev`) the app itself is served from `http://localhost:1420`, and the dev app has no CSP. A pane
refuses that address, but a page could put it in a frame of its own; Margin's code refuses to run there too.

Margin itself sends nothing to the page. Before it loads the frame it opens a TCP connection to the page's port and
closes it again, to tell a stopped server from a slow page.

## Write a local web app for a pane

A page in a folder, served bound to 127.0.0.1:

```sh
mkdir status && cd status
cat > index.html <<'HTML'
<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Status</title></head>
  <body>
    <h1>Status</h1>
    <p id="t"></p>
    <script>document.getElementById('t').textContent = new Date().toLocaleTimeString()</script>
  </body>
</html>
HTML
python3 -m http.server 8080 --bind 127.0.0.1
```

Then in Margin: Settings, Web panes, Bookmarks, Show, name `Status`, address `http://127.0.0.1:8080/`, Add, then Open.

Notes:

- **Bind to 127.0.0.1.** A server bound to all interfaces is reachable from your network; the pane does not need
  that.
- **Ports.** Any port works. Pick one your other tools do not use.
- **CORS is not needed** for requests to the page's own server: the page keeps its own origin. A request to a
  different port is a different origin and needs CORS as in a browser.
- **Live reload.** A dev server's live reload (Vite, webpack, a small watcher) works as in a browser tab, as long
  as its address stays on the allowed hosts. Reload in the pane header loads the bookmark's address again.
- **No secrets in cookies.** The page runs with the cookies and storage of its origin, shared with any other page
  on that host and port. Do not rely on a web pane to keep a secret apart from other local pages.
- **Undo and Select All inside the page.** Margin's Edit menu items for Undo, Redo and Select All do nothing while a
  web pane has focus, so Cmd-Z, Cmd-Shift-Z and Cmd-A do not reach a text field in the page. Copy, cut and paste work.
- **Some media files do not preview.** The asset protocol types a file by its bytes, and a file it cannot place as
  an image, video or audio type would go out as `text/html`, so Margin does not show it: an MP3 is placed only when
  it starts with an ID3 tag or with `FF FB`, `FF F3` or `FF F2`, so files without an ID3 tag in other MPEG framings
  (`FF FA`, `FF E3`, `FF E2` and the like) do not preview, nor do BigTIFF images and empty files.
- **Links in a PDF open nothing outside it.** A link to a web page or another address is blocked and the preview
  stays. Links inside the document (its contents, page references) work. A link to another PDF Margin has shown
  loads that PDF in the frame, and an `about:` link can blank the frame; nothing can run there.
- **Hidden tabs are not loaded.** Only the pane in front has a frame. Switching to another tab removes the frame,
  and switching back loads the page again, so a page that polls stops polling while hidden. Keep state you want
  to survive that on the server or in the page's storage.

## Back and forward

The small buttons after the address go back and forward through the pages visited in that pane. A button is disabled
when there is nowhere to go. All frames in the window share one session history, so a pane steps only over its own
newest entry: after you follow a link in a second web pane, the first pane's Back waits until the second has gone back.
Reload, and switching tabs away and back, make a new frame, whose history starts empty.

Views that change only the `#` part of the address count as pages. Margin cannot read the page's history, only count
entries (`src/lib/webHistory.ts`), and the count stays the same when such a view is opened right after Back, or when
the history is full (100 entries). So after the pointer has been over the page, a button can be enabled with nowhere
to go, and pressing it then does nothing. With two web panes on screen, a `#` view opened after Back can still be
missed when the entry before it is the other pane's. A page that calls `history.back()` itself can leave a button
enabled or disabled wrongly until the next link.

Mouse gestures: hold the right button over the page and drag left to go back, or right to go forward, at least 50
points and mostly sideways. A line follows the pointer until you release the button. Turn them off in Settings, under Web panes. While they are on, a plain right click opens its
menu when you release the button, not when you press it, and a page does not see right-button drags.

The gesture is read by the app from macOS's own mouse events (`src-tauri/src/web_gesture.rs`), only while the pointer
is over a web pane's page. No script goes into the page, no permission is needed, and a page cannot fake one.

## Turn web panes off

Settings, Web panes, "Allow web panes" is on by default. Turning it off closes every open web pane at once, locked
ones too and without asking, hides the bookmarks, and lets no web pane open, also after a restart. The bookmarks stay
saved and come back when you turn it on; the closed panes do not reopen by themselves. The AI has no tool that changes
this switch. If its saved value is damaged, web panes are off.

## Bookmarks and locking

Bookmarks live in Settings, under Web panes: a name, an address and a Lock switch, saved with the other settings.
Add, Edit and Delete manage them; the address is checked when you save. The View menu lists them too.

Opening a bookmark opens its pane beside the preview, or shows the pane already open at that address. Margin keeps
at most 6 web panes open.

A locked bookmark's pane:

- shows a lock on its tab and in its header
- asks before its tab's x (or a middle click) closes it
- stays open through View, Reset layout

Deleting or unlocking a locked bookmark in Settings asks first. Every web pane, locked or not, is saved with the
layout and comes back on launch; when a saved layout holds more than 6, locked ones are kept first, and any locked
one that does not fit is named in a notice. On launch the pane looks up its
bookmark again and checks the address again: a removed bookmark or an address that no longer passes the check shows
an error in the pane and loads nothing.

While a web pane has focus, the page gets the keys: Cmd-W does not close a file tab, and Edit menu Undo, Redo and
Select All do not undo file operations.

## Troubleshooting

| what you see | why, and what to do |
|---|---|
| "Nothing is answering at ..." with Retry | No server listens on that port. Start it, check the port, then Retry. |
| "Blocked a page from going to ..." (shown in the web pane in front, or the only one on screen) | The page or its server tried to go to an address outside the allowed hosts, often a redirect to a login page or to `0.0.0.0`. Change the server to stay on 127.0.0.1 or localhost. Open in browser shows the page outside Margin. |
| "This address is not allowed" | The bookmark's address no longer passes the check, or it is Margin's own address. Edit the bookmark. |
| "Web panes are turned off in Settings." | Turn on "Allow web panes" in Settings, under Web panes. |
| "This bookmark was removed" | The pane's bookmark was deleted. Close the pane, or add the bookmark again. |
| The page loads but scripts or styles are missing | An `https://` page that loads `http://` resources from another host is blocked as mixed content, as in a browser. Serve the page and its resources over the same scheme. |
| "More than 4 servers are being checked at once" after Retry | Margin checks at most 4 servers at a time. Retry again. |
| A blank pane that stays on Loading | The server accepted the connection but has not answered. Check its log, then Reload. |
| The page starts over when you switch tabs | Hidden panes are not loaded (see above). |
