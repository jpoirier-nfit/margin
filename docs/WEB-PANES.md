# Web panes

A web pane shows a page served on your own machine, such as a dashboard, a build status page or a docs preview,
in a pane beside your files. You open it from a bookmark.

## Allowed addresses

A web pane shows only `http://` or `https://` addresses on one of three hosts, on any port:

- `127.0.0.1`
- `localhost`
- `[::1]`

The address must be written exactly that way: lowercase scheme and host, a port from 1 to 65535 without leading
zeros, then any path, query and fragment. Margin refuses everything else, including:

- other schemes: `file:`, `javascript:`, `data:`, `blob:`, `about:`, `ws:`
- a user name or password, which can hide the real host (`http://127.0.0.1@example.com/`)
- hosts that only start like a local one (`http://localhost.example.com/`, `http://127.0.0.1.example.com/`)
- other spellings of a loopback address (`0x7f.1`, `2130706433`, `0177.0.0.1`, `127.1`, `[::ffff:127.0.0.1]`,
  `[0:0:0:0:0:0:0:1]`) and a trailing dot (`localhost.`)
- uppercase, spaces, line breaks, control characters, backslashes and non-ASCII characters anywhere
- Margin's own address

Only these hosts are allowed because a web pane is for local tools. A page on the internet has no place inside a
review app, and a fixed list of literal addresses leaves no room for tricks that make a remote host look local.

One check decides this: `checkWebUrl` in `src/lib/webUrl.ts`. The backend applies the same rule
(`web_pane::check_url` in `src-tauri/src/web_pane.rs`), and both run the same table of cases
(`src/lib/webUrlCases.json`).

## What the page can and cannot do

The page runs in a sandboxed frame (`sandbox="allow-scripts allow-same-origin allow-forms"`, no referrer).

It can:

- run scripts, submit forms, and fetch from its own server, with cookies and storage of its own origin, as in a
  browser tab
- follow links and redirects that stay on the allowed addresses

It cannot:

- call Margin: the frame gets none of the app's scripts, so it has no access to Tauri commands (`invoke`,
  `__TAURI__`), and its address is a different origin from Margin's window, so it cannot reach the window's
  scripts. Tauri refuses any command from a page that is not the app itself, since no capability names a remote
  address.
- read your files: the frame cannot reach the app's file access, and the file previews Margin serves answer only
  the app's own origin
- reach the Claude bridge: the bridge token is never in the UI. The AI has no tool that opens, reads or drives a
  web pane.
- leave the allowed addresses: every navigation of the frame, a redirect included, goes through the same check, and
  one that fails is cancelled with a notice in the pane
- replace Margin's window, open popups or new windows, download files or show alert dialogs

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

Then in Margin: Settings, Web panes, name `Status`, address `http://127.0.0.1:8080/`, Add, then Open.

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
- **Hidden tabs are not loaded.** Only the pane in front has a frame. Switching to another tab removes the frame,
  and switching back loads the page again, so a page that polls stops polling while hidden. Keep state you want
  to survive that on the server or in the page's storage.

## Bookmarks and locking

Bookmarks live in Settings, under Web panes: a name, an address and a Lock switch, saved with the other settings.
Add, Edit and Delete manage them; the address is checked when you save. The View menu lists them too.

Opening a bookmark opens its pane beside the preview, or shows the pane already open at that address. Margin keeps
at most 6 web panes open.

A locked bookmark's pane:

- shows a lock on its tab and in its header
- asks before its tab's x (or a middle click) closes it
- stays open through View, Reset layout

Every web pane, locked or not, is saved with the layout and comes back on launch. On launch the pane looks up its
bookmark again and checks the address again: a removed bookmark or an address that no longer passes the check shows
an error in the pane and loads nothing.

While a web pane has focus, the page gets the keys: Cmd-W does not close a file tab, and Edit menu Undo, Redo and
Select All do not undo file operations.

## Troubleshooting

| what you see | why, and what to do |
|---|---|
| "Nothing is answering at ..." with Retry | No server listens on that port. Start it, check the port, then Retry. |
| "Blocked a page in a web pane from going to ..." | The page or its server tried to go to an address outside the allowed hosts, often a redirect to a login page or to `0.0.0.0`. Change the server to stay on 127.0.0.1, localhost or [::1]. Open in browser shows the page outside Margin. |
| "This address is not allowed" | The bookmark's address no longer passes the check, or it is Margin's own address. Edit the bookmark. |
| "This bookmark was removed" | The pane's bookmark was deleted. Close the pane, or add the bookmark again. |
| The page loads but scripts or styles are missing | An `https://` page that loads `http://` resources from another host is blocked as mixed content, as in a browser. Serve the page and its resources over the same scheme. |
| A blank pane that stays on Loading | The server accepted the connection but has not answered. Check its log, then Reload. |
| The page starts over when you switch tabs | Hidden panes are not loaded (see above). |
