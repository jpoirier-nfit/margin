# Local services an AI agent builds for the owner

An agent sometimes has something better shown as a page than as chat text: a status board, a report with tables
and charts, a docs preview. This file is the convention for such a page: a small service on the owner's own Mac,
bound to 127.0.0.1.

Margin cannot show a web page yet: this build has no web pane. Until it does, the owner opens the address in a
browser. The last section says what changes once web panes are part of Margin.

## The convention

- Bind to `127.0.0.1` only, never `0.0.0.0` or a network address, so nothing outside the Mac can reach it.
- Use a port from 8000 to 8999, and say which one you picked. Never use the port Margin's bridge uses (47821 unless it moved).
- Serve plain HTTP from a folder you made for it, not from the owner's project folder or home folder, so the
  server cannot hand out files the owner did not mean to share.
- Put no secrets, tokens or credentials in the page, its URL or its folder.
- Tell the owner the address, the command that started the server and how to stop it (Ctrl-C in its terminal, or
  `kill` with the process id).

## A static page

In a fresh temporary folder, so the server shares nothing else:

```sh
d=$(mktemp -d) && cd "$d"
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

The page is at `http://127.0.0.1:8080/`.

## A tiny app

Python, standard library only:

```python
from http.server import BaseHTTPRequestHandler, HTTPServer

class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<!doctype html><meta charset=utf-8><h1>Report</h1>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body)

HTTPServer(("127.0.0.1", 8081), Page).serve_forever()
```

Node, no packages:

```js
require('node:http')
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><h1>Report</h1>')
  })
  .listen(8082, '127.0.0.1')
```

## When Margin has web panes

Web panes are planned work (see the backlog in [MAINTAINING.md](MAINTAINING.md)). In their design the owner adds a
page once as a bookmark in Settings and opens it in a pane beside the files, and the agent gets no tool that opens,
reads or drives a web pane. Until they merge, none of this works in Margin.
