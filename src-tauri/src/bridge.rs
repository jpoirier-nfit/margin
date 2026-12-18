//! A local MCP server (Streamable HTTP, JSON responses only) so Claude Code can read what Margin
//! shows and ask it to open a file. Bound to 127.0.0.1, bearer-token protected, and read-only:
//! no tool writes, creates, renames or deletes anything.

use crate::fs_ops;
use crate::git_ops;
use crate::recent_cache::{self, Cache};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

const PREFERRED_PORT: u16 = 47821;
const SERVER_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
const DEFAULT_READ_BYTES: u64 = 200 * 1024;
const HARD_READ_BYTES: u64 = 2 * 1024 * 1024;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const MAX_NOTES: usize = recent_cache::LIMITS.notes_keep;
/// The UI calls the AI active while its last authenticated call is under this many seconds old;
/// a hidden AI tab and the close protection follow it.
pub const ACTIVE_SECS: u64 = 60;
/// The UI calls the AI connected while its last authenticated call is under this many seconds old.
pub const CONNECTED_SECS: u64 = 300;
const MAX_LABEL_CHARS: usize = 64;
/// A burst of calls inside the active window sends at most one `bridge-activity` event per this long.
const EMIT_EVERY: Duration = Duration::from_millis(250);

/// What the UI last reported. The frontend pushes a fresh snapshot whenever it changes.
#[derive(Deserialize, Default, Clone, Debug, PartialEq)]
pub struct UiState {
    pub root: Option<String>,
    pub selected: Option<String>,
    #[serde(rename = "editPath")]
    pub edit_path: Option<String>,
    #[serde(default)]
    pub dirty: bool,
    #[serde(default)]
    pub pinned: Vec<String>,
}

#[derive(Clone)]
pub struct Config {
    pub token: String,
    pub port: u16,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Config").field("token", &"<redacted>").field("port", &self.port).finish()
    }
}

pub struct Request<'a> {
    pub method: &'a str,
    pub path: &'a str,
    pub headers: &'a [(String, String)],
    pub body: &'a [u8],
}

#[derive(Debug)]
pub struct Response {
    pub status: u16,
    pub body: Option<Value>,
    pub allow: Option<&'static str>,
}

impl Response {
    fn status(status: u16) -> Self {
        Response { status, body: None, allow: None }
    }
    fn json(status: u16, body: Value) -> Self {
        Response { status, body: Some(body), allow: None }
    }
}

fn header<'a>(req: &'a Request, name: &str) -> Option<&'a str> {
    req.headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn host_is_local(host: &str, port: u16) -> bool {
    let host = host.to_ascii_lowercase();
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

fn origin_is_local(origin: &str) -> bool {
    let rest = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"));
    let Some(rest) = rest else { return false };
    let host = if let Some(v6) = rest.strip_prefix('[') {
        v6.split(']').next().map(|h| format!("[{h}]")).unwrap_or_default()
    } else {
        rest.split(':').next().unwrap_or_default().to_string()
    };
    matches!(host.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "[::1]")
}

/// The last authenticated bridge call, for the UI's connection indicator. It holds a call's name
/// and time only, never a header, argument or token. The thresholds ride along so the UI reads
/// them from this one place. `age_ms` comes from a monotonic clock, so a change of the wall clock
/// does not move it; `last_at_ms` is the wall time, for display.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    /// The tool a `tools/call` named, else the JSON-RPC method, else `request`.
    pub last_call: Option<String>,
    /// Milliseconds since the Unix epoch.
    pub last_at_ms: Option<u64>,
    /// Milliseconds between the last call and the moment this record was taken.
    pub age_ms: Option<u64>,
    /// Authenticated calls since Margin started.
    pub calls: u64,
    pub active_secs: u64,
    pub connected_secs: u64,
}

impl Default for Activity {
    fn default() -> Self {
        Activity {
            last_call: None,
            last_at_ms: None,
            age_ms: None,
            calls: 0,
            active_secs: ACTIVE_SECS,
            connected_secs: CONNECTED_SECS,
        }
    }
}

impl Activity {
    /// Counts a call. The name keeps ASCII letters, digits and `_./-` only (anything else becomes
    /// `?`) and at most 64 characters.
    pub fn record(&mut self, label: &str, now_ms: u64) {
        self.calls += 1;
        self.last_call = Some(clean_label(label));
        self.last_at_ms = Some(now_ms);
    }
}

fn clean_label(label: &str) -> String {
    label
        .chars()
        .take(MAX_LABEL_CHARS)
        .map(|c| if c.is_ascii_alphanumeric() || "_./-".contains(c) { c } else { '?' })
        .collect()
}

/// The activity record with the monotonic times it is aged and throttled by.
#[derive(Default)]
pub struct ActivityLog {
    activity: Activity,
    last_call: Option<Instant>,
    last_emit: Option<Instant>,
}

impl ActivityLog {
    /// Records a call and returns the record to emit. A call made while the AI is already active,
    /// under `EMIT_EVERY` after the last event, returns `None`; the record still counts it, and
    /// `bridge_activity` returns the full count.
    pub fn record(&mut self, label: &str, now_ms: u64, now: Instant) -> Option<Activity> {
        let was_active = self.last_call.is_some_and(|t| now.duration_since(t) < Duration::from_secs(ACTIVE_SECS));
        self.activity.record(label, now_ms);
        self.last_call = Some(now);
        if was_active && self.last_emit.is_some_and(|t| now.duration_since(t) < EMIT_EVERY) {
            return None;
        }
        self.last_emit = Some(now);
        Some(self.snapshot(now))
    }

    /// The record as of `now`, with the age of the last call.
    pub fn snapshot(&self, now: Instant) -> Activity {
        let age_ms = self.last_call.map(|t| u64::try_from(now.duration_since(t).as_millis()).unwrap_or(u64::MAX));
        Activity { age_ms, ..self.activity.clone() }
    }
}

/// The `seen` callback the server runs: records each call in `log`, then hands the record to `emit`
/// when `ActivityLog::record` says one is due.
pub fn recorder(log: Arc<Mutex<ActivityLog>>, emit: impl Fn(Activity) + Send + Sync + 'static) -> Arc<dyn Fn(&str) + Send + Sync> {
    Arc::new(move |label| {
        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let due = log.lock().ok().and_then(|mut l| l.record(label, now_ms, Instant::now()));
        if let Some(activity) = due {
            emit(activity);
        }
    })
}

/// The name an authenticated request is recorded under.
fn call_label(req: &Request) -> String {
    let msg: Value = serde_json::from_slice(req.body).unwrap_or(Value::Null);
    let label = match msg.get("method").and_then(Value::as_str) {
        Some("tools/call") => msg.pointer("/params/name").and_then(Value::as_str).unwrap_or("tools/call"),
        Some(method) => method,
        None => "request",
    };
    label.to_string()
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// Handles one HTTP request without touching a socket. `open` is called with a validated
/// absolute path when a tool asks the UI to show a file. `seen` is called with the call's name for a
/// `POST /mcp` that passed the Host, Origin and token checks, before the call runs; a rejected request,
/// another path or another method never reaches it.
pub fn handle(
    req: &Request,
    cfg: &Config,
    ui: &Mutex<UiState>,
    open: &dyn Fn(&str),
    seen: &dyn Fn(&str),
) -> Response {
    let Some(host) = header(req, "host") else { return Response::status(403) };
    if !host_is_local(host, cfg.port) {
        return Response::status(403);
    }
    if header(req, "origin").is_some_and(|o| !origin_is_local(o)) {
        return Response::status(403);
    }
    let presented = header(req, "authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    if !constant_time_eq(presented.as_bytes(), cfg.token.as_bytes()) {
        return Response::status(401);
    }
    if req.path != "/mcp" {
        return Response::status(404);
    }
    if req.method != "POST" {
        return Response { allow: Some("POST"), ..Response::status(405) };
    }
    seen(&call_label(req));
    let msg: Value = match serde_json::from_slice(req.body) {
        Ok(v) => v,
        Err(_) => return Response::json(400, rpc_error(Value::Null, -32700, "Parse error")),
    };
    if !msg.is_object() {
        return Response::json(400, rpc_error(Value::Null, -32600, "Expected a single JSON-RPC message"));
    }
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        return Response::json(400, rpc_error(Value::Null, -32600, "Missing method"));
    };
    let Some(id) = msg.get("id").cloned() else {
        return Response::status(202); // notification, e.g. notifications/initialized
    };
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let reply = match method {
        "initialize" => json!({"jsonrpc": "2.0", "id": id, "result": initialize_result(&params)}),
        "ping" => json!({"jsonrpc": "2.0", "id": id, "result": {}}),
        "tools/list" => json!({"jsonrpc": "2.0", "id": id, "result": {"tools": tool_definitions()}}),
        "tools/call" => match call_tool(&params, ui, open) {
            Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
            Err(ToolFailure::Protocol(m)) => rpc_error(id, -32602, &m),
            Err(ToolFailure::Tool(m)) => json!({
                "jsonrpc": "2.0", "id": id,
                "result": {"content": [{"type": "text", "text": m}], "isError": true}
            }),
        },
        _ => rpc_error(id, -32601, "Method not found"),
    };
    Response::json(200, reply)
}

fn initialize_result(params: &Value) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
    let version = SERVER_VERSIONS.iter().find(|v| **v == requested).unwrap_or(&SERVER_VERSIONS[0]);
    json!({
        "protocolVersion": version,
        "capabilities": {"tools": {"listChanged": false}},
        "serverInfo": {"name": "margin", "title": "Margin", "version": env!("CARGO_PKG_VERSION")},
        "instructions": "Margin is a read-only review app. Use these tools to see which file and note the owner has open, read files under the open folder, and ask Margin to show a file."
    })
}

fn tool_definitions() -> Value {
    let path_arg = json!({"type": "string", "description": "Absolute path, or a path relative to the open folder"});
    json!([
        {
            "name": "margin_get_state",
            "title": "Margin state",
            "description": "What Margin is showing: open folder, selected file, the note in the editor, whether any note has unsaved edits (an open tab included), pinned files, the 10 most recently changed files, and the git branch. The file list comes from a walk at most a few seconds old: recent_stale is true when it is older or still being built, recent_truncated when the walk stopped at its size or time budget.",
            "inputSchema": {"type": "object", "properties": {
                "recent": {"type": "boolean", "description": "Include recent_changed (default true). Pass false for the UI state alone."}
            }},
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "margin_read_file",
            "title": "Read a file",
            "description": "Read a text file inside the open folder from disk. Binary files are refused and large files are truncated.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": path_arg,
                    "max_bytes": {"type": "integer", "description": "Default 204800, at most 2097152"}
                },
                "required": ["path"]
            },
            "annotations": {"readOnlyHint": true}
        },
        {
            "name": "margin_open_file",
            "title": "Open a file in Margin",
            "description": "Select a file in Margin's UI and expand the tree to it. Changes only what is displayed.",
            "inputSchema": {"type": "object", "properties": {"path": path_arg}, "required": ["path"]},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": true}
        },
        {
            "name": "margin_focus_file",
            "title": "Focus a file in Margin",
            "description": "Same as margin_open_file: show this file in Margin.",
            "inputSchema": {"type": "object", "properties": {"path": path_arg}, "required": ["path"]},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": true}
        },
        {
            "name": "margin_list_notes",
            "title": "List notes",
            "description": "List .md, .markdown and .txt files in the open folder (or a subfolder), newest first, up to 200. The list comes from a walk at most a few seconds old: stale is true when it is older or still being built, truncated when there are more notes or the walk stopped at its budget.",
            "inputSchema": {"type": "object", "properties": {"dir": {"type": "string", "description": "Subfolder to list; defaults to the open folder"}}},
            "annotations": {"readOnlyHint": true}
        }
    ])
}

enum ToolFailure {
    /// An unknown tool: a JSON-RPC error.
    Protocol(String),
    /// A tool that ran and failed: reported in the result so the model can see it.
    Tool(String),
}

impl From<String> for ToolFailure {
    fn from(m: String) -> Self {
        ToolFailure::Tool(m)
    }
}

fn call_tool(params: &Value, ui: &Mutex<UiState>, open: &dyn Fn(&str)) -> Result<Value, ToolFailure> {
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or(Value::Null);
    let snapshot = ui.lock().map(|g| g.clone()).unwrap_or_default();
    let out = match name {
        "margin_get_state" => {
            let recent = match args.get("recent") {
                None | Some(Value::Null) => true,
                Some(Value::Bool(b)) => *b,
                Some(_) => return Err(ToolFailure::Tool("recent must be a boolean".to_string())),
            };
            get_state(&snapshot, recent, recent_cache::shared())?
        }
        "margin_read_file" => {
            let root = require_root(&snapshot)?;
            let path = string_arg(&args, "path")?;
            let max = args.get("max_bytes").and_then(Value::as_u64).unwrap_or(DEFAULT_READ_BYTES);
            read_file(&root, &path, max)?
        }
        "margin_open_file" | "margin_focus_file" => {
            let root = require_root(&snapshot)?;
            let path = confine(&root, &string_arg(&args, "path")?)?;
            open(&path.to_string_lossy());
            json!({"ok": true})
        }
        "margin_list_notes" => {
            let root = require_root(&snapshot)?;
            list_notes(&root, args.get("dir").and_then(Value::as_str), recent_cache::shared())?
        }
        _ => return Err(ToolFailure::Protocol(format!("Unknown tool: {name}"))),
    };
    let text = serde_json::to_string_pretty(&out).unwrap_or_default();
    Ok(json!({"content": [{"type": "text", "text": text}], "structuredContent": out}))
}

fn string_arg(args: &Value, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("Missing string argument: {key}"))
}

fn require_root(ui: &UiState) -> Result<PathBuf, String> {
    let root = ui.root.as_deref().ok_or("Margin has no folder open")?;
    fs::canonicalize(root).map_err(|e| format!("Open folder is unavailable: {e}"))
}

/// Resolves `input` (absolute, or relative to `root`) and requires the real path to stay inside
/// `root`. `root` must already be canonical. Symlinks and `..` are resolved before the check.
pub fn confine(root: &Path, input: &str) -> Result<PathBuf, String> {
    let joined = if Path::new(input).is_absolute() { PathBuf::from(input) } else { root.join(input) };
    let real = fs::canonicalize(&joined).map_err(|e| format!("{input}: {e}"))?;
    if !real.starts_with(root) {
        return Err(format!("{input}: outside the open folder"));
    }
    if real.strip_prefix(root).is_ok_and(|rel| rel.components().any(|c| c == Component::Normal(".git".as_ref()))) {
        return Err(format!("{input}: .git internals are not exposed"));
    }
    Ok(real)
}

fn read_file(root: &Path, input: &str, max: u64) -> Result<Value, String> {
    let path = confine(root, input)?;
    let cap = max.clamp(1, HARD_READ_BYTES);
    let file = fs_ops::read_text(&path.to_string_lossy(), cap)?;
    if file.binary {
        return Err(format!("{input}: binary file, refusing to read"));
    }
    Ok(json!({
        "path": path.to_string_lossy(),
        "content": file.content,
        "truncated": file.truncated,
        "size": file.size,
    }))
}

fn epoch_secs() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

/// The repository holding the selected file, else the one holding the open folder, with its branch.
fn git_repo_state(ui: &UiState, root: &str, cache: &Cache) -> Option<Value> {
    let anchor = ui.selected.as_deref().filter(|s| Path::new(s).starts_with(root)).unwrap_or(root);
    let repo = git_ops::find_repo_root(anchor)?;
    let (branch, stale) = cache.branch(&repo);
    Some(json!({"branch": branch?, "repo": repo, "stale": stale}))
}

fn get_state(ui: &UiState, recent: bool, cache: &Arc<Cache>) -> Result<Value, String> {
    let now = epoch_secs();
    let mut state = json!({
        "root": ui.root,
        "selected_file": ui.selected,
        "open_note": ui.edit_path,
        "note_has_unsaved_edits": ui.dirty,
        "pinned_files": ui.pinned,
    });
    if recent {
        state["recent_changed"] = json!([]);
    }
    if let Some(root) = ui.root.as_deref() {
        if recent {
            let real = fs::canonicalize(root).map_or_else(|_| root.to_string(), |p| p.to_string_lossy().into_owned());
            if let Ok(served) = cache.get(&real, &real, crate::hidden::current()) {
                state["recent_changed"] = served
                    .listing
                    .recent
                    .iter()
                    .take(recent_cache::LIMITS.recent_keep)
                    .map(|e| json!({"path": e.path, "modified": e.mtime, "age_seconds": (now - e.mtime).max(0.0).round()}))
                    .collect();
                state["recent_stale"] = json!(served.stale);
                state["recent_truncated"] = json!(served.listing.truncated);
                state["recent_age_ms"] = json!(served.age.as_millis() as u64);
            }
        }
        if let Some(git) = git_repo_state(ui, root, cache) {
            state["git"] = git;
        }
    }
    Ok(state)
}

fn list_notes(root: &Path, dir: Option<&str>, cache: &Arc<Cache>) -> Result<Value, String> {
    let base = match dir {
        Some(d) if !d.is_empty() => confine(root, d)?,
        _ => root.to_path_buf(),
    };
    if !base.is_dir() {
        return Err(format!("{}: not a folder", base.display()));
    }
    let served = cache.get(&root.to_string_lossy(), &base.to_string_lossy(), crate::hidden::current())?;
    let listing = &served.listing;
    let list: Vec<Value> = listing
        .notes
        .iter()
        .take(MAX_NOTES)
        .map(|e| json!({"path": e.path, "size": e.size, "modified": e.mtime}))
        .collect();
    Ok(json!({
        "notes": list,
        "truncated": listing.notes_total > MAX_NOTES || listing.truncated,
        "stale": served.stale,
        "age_ms": served.age.as_millis() as u64,
    }))
}

// --- config and server ---------------------------------------------------------------------

fn random_token() -> std::io::Result<String> {
    let mut bytes = [0u8; 32];
    fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The token and port `bridge.json` in `dir` holds, each `None` when missing or malformed.
fn saved_config(dir: &Path) -> (Option<String>, Option<u16>) {
    let saved = fs::read_to_string(dir.join("bridge.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or(Value::Null);
    let token = saved.get("token").and_then(Value::as_str).filter(|t| t.len() == 64).map(str::to_string);
    let port = saved.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0);
    (token, port)
}

pub fn write_config(dir: &Path, cfg: &Config) -> Result<(), String> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let tmp = dir.join("bridge.json.tmp");
    let body = json!({"token": cfg.token, "port": cfg.port}).to_string();
    // A fresh file every time: a leftover temp file keeps its own mode, and a symlink would be followed.
    let _ = fs::remove_file(&tmp);
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|e| format!("bridge.json: {e}"))?;
    f.write_all(body.as_bytes()).map_err(|e| format!("bridge.json: {e}"))?;
    fs::rename(&tmp, dir.join("bridge.json")).map_err(|e| format!("bridge.json: {e}"))
}

/// Binds 127.0.0.1 on the preferred port, or an OS-assigned one when it is busy.
pub fn bind(preferred: u16) -> Result<(tiny_http::Server, u16), String> {
    let server = tiny_http::Server::http(("127.0.0.1", preferred))
        .or_else(|_| tiny_http::Server::http(("127.0.0.1", 0)))
        .map_err(|e| format!("bind: {e}"))?;
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("bind: no ip address")?;
    Ok((server, port))
}

/// A running bridge's listener and config. `moved_from` is the port Claude Code was last told to
/// use when the bridge is now on another one.
pub struct Started {
    pub server: tiny_http::Server,
    pub cfg: Config,
    pub moved_from: Option<u16>,
}

/// Binds the bridge and saves `bridge.json`. When the bridge lands on a port other than `preferred`
/// or the one `bridge.json` named, the token is replaced: a token already given to Claude Code,
/// and to whatever now holds that old port, stops working.
pub fn start(dir: &Path, preferred: u16) -> Result<Started, String> {
    let (saved_token, saved_port) = saved_config(dir);
    let (server, port) = bind(preferred)?;
    let previous = saved_port.unwrap_or(preferred);
    let moved_from = if port != previous {
        Some(previous)
    } else if port != preferred {
        Some(preferred)
    } else {
        None
    };
    let token = match saved_token {
        Some(token) if moved_from.is_none() => token,
        _ => random_token().map_err(|e| format!("token: {e}"))?,
    };
    let cfg = Config { token, port };
    write_config(dir, &cfg)?;
    Ok(Started { server, cfg, moved_from })
}

pub fn serve(
    server: tiny_http::Server,
    cfg: Config,
    ui: Arc<Mutex<UiState>>,
    open: Arc<dyn Fn(&str) + Send + Sync>,
    seen: Arc<dyn Fn(&str) + Send + Sync>,
) {
    let server = Arc::new(server);
    for mut request in server.incoming_requests() {
        let (cfg, ui, open, seen) = (cfg.clone(), ui.clone(), open.clone(), seen.clone());
        std::thread::spawn(move || {
            let headers: Vec<(String, String)> = request
                .headers()
                .iter()
                .map(|h| (h.field.to_string(), h.value.to_string()))
                .collect();
            let mut body = Vec::new();
            let _ = request.as_reader().take(MAX_BODY_BYTES as u64 + 1).read_to_end(&mut body);
            let resp = if body.len() > MAX_BODY_BYTES {
                Response::status(413)
            } else {
                let url = request.url().to_string();
                let path = url.split('?').next().unwrap_or("");
                let method = request.method().as_str().to_string();
                handle(&Request { method: &method, path, headers: &headers, body: &body }, &cfg, &ui, &*open, &*seen)
            };
            let mut out = tiny_http::Response::from_data(
                resp.body.map(|b| b.to_string().into_bytes()).unwrap_or_default(),
            )
            .with_status_code(resp.status);
            let hdr = |k: &str, v: &str| tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).ok();
            if resp.status == 200 || resp.status == 400 {
                out.add_header(hdr("Content-Type", "application/json").unwrap());
            }
            if resp.status == 401 {
                out.add_header(hdr("WWW-Authenticate", "Bearer").unwrap());
            }
            if let Some(allow) = resp.allow {
                out.add_header(hdr("Allow", allow).unwrap());
            }
            let _ = request.respond(out);
        });
    }
}

// --- Tauri wiring --------------------------------------------------------------------------

#[derive(Default)]
pub struct BridgeState {
    ui: Arc<Mutex<UiState>>,
    activity: Arc<Mutex<ActivityLog>>,
    config: Mutex<Option<Config>>,
    status: Mutex<Status>,
}

/// What the UI shows about the bridge. `moves` counts port moves in this run, so the UI can tell
/// a new move from one the owner already dismissed.
#[derive(Serialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub port: Option<u16>,
    pub moved_from: Option<u16>,
    pub moves: u32,
}

/// Starts the server. Any failure is logged and the app carries on without the bridge.
pub fn init(app: &AppHandle) {
    let state = BridgeState::default();
    let ui = state.ui.clone();
    let activity = state.activity.clone();
    match start(&crate::state_dir(), PREFERRED_PORT) {
        Ok(Started { server, cfg, moved_from }) => {
            if let Some(from) = moved_from {
                eprintln!("bridge: port {from} unavailable, moved to {}; the token was replaced", cfg.port);
            }
            *state.status.lock().unwrap() =
                Status { port: Some(cfg.port), moved_from, moves: u32::from(moved_from.is_some()) };
            *state.config.lock().unwrap() = Some(cfg.clone());
            let handle = app.clone();
            let open: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(move |p| {
                let _ = handle.emit("bridge-open", json!({"path": p}));
            });
            let handle = app.clone();
            let seen = recorder(activity, move |a| {
                let _ = handle.emit("bridge-activity", a);
            });
            std::thread::spawn(move || serve(server, cfg, ui, open, seen));
        }
        Err(e) => eprintln!("bridge: not started: {e}"),
    }
    app.manage(state);
}

#[tauri::command]
pub fn bridge_report_state(state: State<BridgeState>, snapshot: UiState) {
    if let Ok(mut ui) = state.ui.lock() {
        *ui = snapshot;
    }
}

#[tauri::command]
pub fn bridge_status(state: State<BridgeState>) -> Result<Status, String> {
    state.status.lock().map(|s| s.clone()).map_err(|e| e.to_string())
}

/// The last authenticated bridge call, aged to now; the `bridge-activity` event carries the same,
/// at most every `EMIT_EVERY` while the AI stays active.
#[tauri::command]
pub fn bridge_activity(state: State<BridgeState>) -> Result<Activity, String> {
    state.activity.lock().map(|l| l.snapshot(Instant::now())).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn bridge_connect_command(state: State<BridgeState>) -> Result<String, String> {
    let cfg = state.config.lock().map_err(|e| e.to_string())?;
    let cfg = cfg.as_ref().ok_or("The Claude bridge is not running")?;
    Ok(connect_command(cfg))
}

pub fn connect_command(cfg: &Config) -> String {
    format!(
        "claude mcp remove margin >/dev/null 2>&1; claude mcp add --transport http margin http://127.0.0.1:{}/mcp --header \"Authorization: Bearer {}\"",
        cfg.port, cfg.token
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    const TOKEN: &str = "t0ken-t0ken-t0ken-t0ken-t0ken-t0ken-t0ken-t0ken-t0ken-t0ken-abcd";

    fn cfg() -> Config {
        Config { token: TOKEN.to_string(), port: 5000 }
    }

    fn headers(extra: &[(&str, &str)]) -> Vec<(String, String)> {
        let mut h = vec![
            ("Host".to_string(), "127.0.0.1:5000".to_string()),
            ("Authorization".to_string(), format!("Bearer {TOKEN}")),
        ];
        h.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        h
    }

    fn post(h: &[(String, String)], body: &Value, ui: &Mutex<UiState>, opened: &Mutex<Vec<String>>) -> Response {
        let bytes = body.to_string();
        let open = |p: &str| opened.lock().unwrap().push(p.to_string());
        handle(&Request { method: "POST", path: "/mcp", headers: h, body: bytes.as_bytes() }, &cfg(), ui, &open, &|_| {})
    }

    fn call(ui: &Mutex<UiState>, tool: &str, args: Value) -> Value {
        let opened = Mutex::new(vec![]);
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}});
        post(&headers(&[]), &body, ui, &opened).body.unwrap()
    }

    /// `call`, repeated until the list in the answer is fresh: a cold walk can outlast the cold wait
    /// while the suite loads the disk. At most 30 s.
    fn fresh_reply(ui: &Mutex<UiState>, tool: &str, args: Value) -> Value {
        let flag = if tool == "margin_get_state" { "recent_stale" } else { "stale" };
        let started = Instant::now();
        loop {
            let reply = call(ui, tool, args.clone());
            if reply["result"]["structuredContent"][flag] != json!(true) || started.elapsed() > Duration::from_secs(30) {
                return reply;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn ui_for(root: &Path) -> Mutex<UiState> {
        Mutex::new(UiState { root: Some(root.to_string_lossy().into_owned()), ..Default::default() })
    }

    fn is_tool_error(reply: &Value) -> bool {
        reply["result"]["isError"] == json!(true)
    }

    #[test]
    fn confine_accepts_inside_and_rejects_outside_and_dotdot() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("sub/a.txt"), "a").unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("x.txt"), "x").unwrap();

        assert!(confine(&root, "sub/a.txt").is_ok());
        assert!(confine(&root, root.join("sub/a.txt").to_str().unwrap()).is_ok());
        assert!(confine(&root, "sub/../sub/a.txt").is_ok());
        assert!(confine(&root, outside.path().join("x.txt").to_str().unwrap()).is_err());
        let up = format!("../{}/x.txt", outside.path().file_name().unwrap().to_string_lossy());
        assert!(confine(&root, &up).is_err());
        assert!(confine(&root, "missing.txt").is_err());
    }

    #[test]
    fn confine_rejects_symlink_escape_and_git_internals() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "s").unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret.txt"), root.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("linkdir")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "c").unwrap();

        assert!(confine(&root, "link.txt").is_err());
        assert!(confine(&root, "linkdir/secret.txt").is_err());
        assert!(confine(&root, ".git/config").is_err());
    }

    #[test]
    fn requests_without_or_with_wrong_token_get_401() {
        let ui = Mutex::new(UiState::default());
        let opened = Mutex::new(vec![]);
        let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"});
        let none = vec![("Host".to_string(), "127.0.0.1:5000".to_string())];
        assert_eq!(post(&none, &ping, &ui, &opened).status, 401);
        let wrong = vec![
            ("Host".to_string(), "127.0.0.1:5000".to_string()),
            ("Authorization".to_string(), "Bearer nope".to_string()),
        ];
        assert_eq!(post(&wrong, &ping, &ui, &opened).status, 401);
        assert_eq!(post(&headers(&[]), &ping, &ui, &opened).status, 200);
    }

    #[test]
    fn bad_host_or_origin_is_rejected_even_with_the_token() {
        let ui = Mutex::new(UiState::default());
        let opened = Mutex::new(vec![]);
        let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"});
        let bad_host = vec![
            ("Host".to_string(), "evil.example:5000".to_string()),
            ("Authorization".to_string(), format!("Bearer {TOKEN}")),
        ];
        assert_eq!(post(&bad_host, &ping, &ui, &opened).status, 403);
        let wrong_port = vec![
            ("Host".to_string(), "127.0.0.1:6000".to_string()),
            ("Authorization".to_string(), format!("Bearer {TOKEN}")),
        ];
        assert_eq!(post(&wrong_port, &ping, &ui, &opened).status, 403);
        assert_eq!(post(&headers(&[("Origin", "https://evil.example")]), &ping, &ui, &opened).status, 403);
        assert_eq!(post(&headers(&[("Origin", "http://localhost:3000")]), &ping, &ui, &opened).status, 200);
        let lh = vec![
            ("Host".to_string(), "localhost:5000".to_string()),
            ("Authorization".to_string(), format!("Bearer {TOKEN}")),
        ];
        assert_eq!(post(&lh, &ping, &ui, &opened).status, 200);
    }

    #[test]
    fn get_is_405_and_notification_is_202() {
        let ui = Mutex::new(UiState::default());
        let opened = Mutex::new(vec![]);
        let h = headers(&[]);
        let get = handle(&Request { method: "GET", path: "/mcp", headers: &h, body: b"" }, &cfg(), &ui, &|_| {}, &|_| {});
        assert_eq!((get.status, get.allow), (405, Some("POST")));
        let note = json!({"jsonrpc": "2.0", "method": "notifications/initialized"});
        let r = post(&h, &note, &ui, &opened);
        assert_eq!((r.status, r.body.is_none()), (202, true));
        let other = handle(&Request { method: "POST", path: "/other", headers: &h, body: b"{}" }, &cfg(), &ui, &|_| {}, &|_| {});
        assert_eq!(other.status, 404);
    }

    #[test]
    fn initialize_negotiates_version_and_declares_tools() {
        let ui = Mutex::new(UiState::default());
        let opened = Mutex::new(vec![]);
        let init = |v: &str| {
            let body = json!({"jsonrpc": "2.0", "id": 7, "method": "initialize",
                "params": {"protocolVersion": v, "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}});
            post(&headers(&[]), &body, &ui, &opened).body.unwrap()
        };
        let old = init("2025-06-18");
        assert_eq!(old["id"], 7);
        assert_eq!(old["result"]["protocolVersion"], "2025-06-18");
        assert!(old["result"]["capabilities"]["tools"].is_object());
        assert_eq!(old["result"]["serverInfo"]["name"], "margin");
        assert_eq!(init("1999-01-01")["result"]["protocolVersion"], "2025-11-25");
    }

    #[test]
    fn tools_list_has_five_read_only_tools_with_schemas() {
        let ui = Mutex::new(UiState::default());
        let opened = Mutex::new(vec![]);
        let body = json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"});
        let reply = post(&headers(&[]), &body, &ui, &opened).body.unwrap();
        let tools = reply["result"]["tools"].as_array().unwrap();
        let names: Vec<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(
            names,
            ["margin_get_state", "margin_read_file", "margin_open_file", "margin_focus_file", "margin_list_notes"]
        );
        assert!(tools.iter().all(|t| t["inputSchema"]["type"] == "object"));
    }

    #[test]
    fn unknown_method_and_unknown_tool_are_rpc_errors() {
        let ui = Mutex::new(UiState::default());
        let opened = Mutex::new(vec![]);
        let m = post(&headers(&[]), &json!({"jsonrpc": "2.0", "id": 1, "method": "nope"}), &ui, &opened);
        assert_eq!(m.body.unwrap()["error"]["code"], -32601);
        let t = call(&ui, "margin_delete_everything", json!({}));
        assert_eq!(t["error"]["code"], -32602);
        let bad = handle(&Request { method: "POST", path: "/mcp", headers: &headers(&[]), body: b"{" }, &cfg(), &ui, &|_| {}, &|_| {});
        assert_eq!(bad.status, 400);
    }

    #[test]
    fn read_file_returns_text_truncates_and_refuses_binary_and_outside() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("a.txt"), "hello world").unwrap();
        fs::write(root.join("b.bin"), [1u8, 0, 2]).unwrap();
        fs::write(root.join("big.txt"), vec![b'x'; (HARD_READ_BYTES + 10) as usize]).unwrap();
        let ui = ui_for(&root);

        let ok = call(&ui, "margin_read_file", json!({"path": "a.txt"}));
        assert_eq!(ok["result"]["structuredContent"]["content"], "hello world");
        assert_eq!(ok["result"]["structuredContent"]["truncated"], false);

        let cut = call(&ui, "margin_read_file", json!({"path": "a.txt", "max_bytes": 5}));
        assert_eq!(cut["result"]["structuredContent"]["content"], "hello");
        assert_eq!(cut["result"]["structuredContent"]["truncated"], true);

        assert!(is_tool_error(&call(&ui, "margin_read_file", json!({"path": "b.bin"}))));
        assert!(is_tool_error(&call(&ui, "margin_read_file", json!({"path": "../etc/passwd"}))));
        assert!(is_tool_error(&call(&ui, "margin_read_file", json!({}))));

        let huge = call(&ui, "margin_read_file", json!({"path": "big.txt", "max_bytes": u64::MAX}));
        let content = huge["result"]["structuredContent"]["content"].as_str().unwrap();
        assert_eq!(content.len() as u64, HARD_READ_BYTES);
        assert_eq!(huge["result"]["structuredContent"]["truncated"], true);

        let default_cap = call(&ui, "margin_read_file", json!({"path": "big.txt"}));
        let n = default_cap["result"]["structuredContent"]["content"].as_str().unwrap().len() as u64;
        assert_eq!(n, DEFAULT_READ_BYTES);
    }

    #[test]
    fn read_file_without_an_open_folder_is_a_tool_error() {
        let ui = Mutex::new(UiState::default());
        assert!(is_tool_error(&call(&ui, "margin_read_file", json!({"path": "a.txt"}))));
    }

    #[test]
    fn open_and_focus_validate_then_emit_the_canonical_path() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("a.txt"), "a").unwrap();
        let ui = ui_for(&root);
        let opened = Mutex::new(vec![]);
        let h = headers(&[]);
        for tool in ["margin_open_file", "margin_focus_file"] {
            let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": tool, "arguments": {"path": "a.txt"}}});
            let r = post(&h, &body, &ui, &opened).body.unwrap();
            assert_eq!(r["result"]["structuredContent"], json!({"ok": true}));
        }
        let want = root.join("a.txt").to_string_lossy().into_owned();
        assert_eq!(*opened.lock().unwrap(), [want.clone(), want]);

        let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "margin_open_file", "arguments": {"path": "/etc/hosts"}}});
        assert!(is_tool_error(&post(&h, &body, &ui, &opened).body.unwrap()));
        assert_eq!(opened.lock().unwrap().len(), 2);
    }

    #[test]
    fn list_notes_returns_only_notes_newest_first_and_honours_dir() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("old.md"), "o").unwrap();
        fs::write(root.join("code.rs"), "c").unwrap();
        fs::write(root.join("sub/inner.txt"), "i").unwrap();
        let past = SystemTime::now() - std::time::Duration::from_secs(3600);
        fs::File::options().write(true).open(root.join("old.md")).unwrap().set_modified(past).unwrap();
        let ui = ui_for(&root);

        let all = fresh_reply(&ui, "margin_list_notes", json!({}));
        let notes = all["result"]["structuredContent"]["notes"].as_array().unwrap().clone();
        let names: Vec<_> = notes.iter().map(|n| n["path"].as_str().unwrap().rsplit('/').next().unwrap().to_string()).collect();
        assert_eq!(names, ["inner.txt", "old.md"]);

        let sub = fresh_reply(&ui, "margin_list_notes", json!({"dir": "sub"}));
        assert_eq!(sub["result"]["structuredContent"]["notes"].as_array().unwrap().len(), 1);
        assert!(is_tool_error(&call(&ui, "margin_list_notes", json!({"dir": ".."}))));
    }

    #[test]
    fn list_notes_and_recent_changed_omit_system_junk_but_read_file_still_works() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("real.md"), "r").unwrap();
        fs::write(root.join("._real.md"), "fork").unwrap();
        fs::write(root.join(".DS_Store"), "junk").unwrap();
        let ui = ui_for(&root);

        let notes = fresh_reply(&ui, "margin_list_notes", json!({}));
        assert_eq!(notes["result"]["structuredContent"]["notes"].as_array().unwrap().len(), 1);
        let state = fresh_reply(&ui, "margin_get_state", json!({}));
        assert_eq!(state["result"]["structuredContent"]["recent_changed"].as_array().unwrap().len(), 1);
        let read = call(&ui, "margin_read_file", json!({"path": ".DS_Store"}));
        assert!(!is_tool_error(&read), "an explicit read of a hidden file still works");
    }

    #[test]
    fn get_state_reports_ui_snapshot_and_recent_files() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("a.md"), "a").unwrap();
        let ui = Mutex::new(UiState {
            root: Some(root.to_string_lossy().into_owned()),
            selected: Some("/x/sel.md".into()),
            edit_path: Some("/x/note.md".into()),
            dirty: true,
            pinned: vec!["/x/p.md".into()],
        });
        let s = fresh_reply(&ui, "margin_get_state", json!({}))["result"]["structuredContent"].clone();
        assert_eq!(s["selected_file"], "/x/sel.md");
        assert_eq!(s["open_note"], "/x/note.md");
        assert_eq!(s["note_has_unsaved_edits"], true);
        assert_eq!(s["pinned_files"], json!(["/x/p.md"]));
        assert_eq!(s["recent_changed"].as_array().unwrap().len(), 1);
        assert!(s["recent_changed"][0]["age_seconds"].is_number());

        // A note in a background tab whose save has not landed still counts, with no note in the editor.
        let background = Mutex::new(UiState { dirty: true, ..UiState::default() });
        let b = call(&background, "margin_get_state", json!({}))["result"]["structuredContent"].clone();
        assert_eq!((b["open_note"].clone(), b["note_has_unsaved_edits"].clone()), (Value::Null, json!(true)));

        let empty = call(&Mutex::new(UiState::default()), "margin_get_state", json!({}));
        let e = &empty["result"]["structuredContent"];
        assert_eq!((e["pinned_files"].clone(), e["note_has_unsaved_edits"].clone()), (json!([]), json!(false)));
    }

    #[test]
    fn config_is_saved_with_0600_and_read_back() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempdir().unwrap();
        let token = random_token().unwrap();
        assert_eq!(token.len(), 64);
        write_config(d.path(), &Config { token: token.clone(), port: 1234 }).unwrap();
        let mode = fs::metadata(d.path().join("bridge.json")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(saved_config(d.path()), (Some(token.clone()), Some(1234)));
        assert_ne!(random_token().unwrap(), token);
    }

    /// A port nothing listens on right now, and a different one on every call. It is taken below
    /// the OS ephemeral range (49152 and up), so no `bind(0)` or outgoing connection made by a test
    /// running in parallel can be handed it between this check and the test binding it.
    fn free_port() -> u16 {
        use std::sync::atomic::{AtomicU16, Ordering};
        // Spread by process id so two test binaries running at once start far apart.
        static NEXT: AtomicU16 = AtomicU16::new(0);
        let base = 20_000 + (std::process::id() % 500) as u16 * 40;
        loop {
            let port = base + NEXT.fetch_add(1, Ordering::SeqCst);
            assert!(port < 49_152, "no free test port below the ephemeral range");
            if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
                return port;
            }
        }
    }

    fn saved(dir: &Path) -> Value {
        serde_json::from_str(&fs::read_to_string(dir.join("bridge.json")).unwrap()).unwrap()
    }

    #[test]
    fn start_on_a_busy_port_moves_and_replaces_the_token() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempdir().unwrap();
        let squatter = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy = squatter.local_addr().unwrap().port();
        write_config(d.path(), &Config { token: TOKEN.into(), port: busy }).unwrap();

        let started = start(d.path(), busy).unwrap();
        assert_ne!(started.cfg.port, busy);
        assert_ne!(started.cfg.token, TOKEN);
        assert_eq!(started.cfg.token.len(), 64);
        assert_eq!(started.moved_from, Some(busy));
        let file = saved(d.path());
        assert_eq!(file["port"], started.cfg.port);
        assert_eq!(file["token"], started.cfg.token.as_str());
        let mode = fs::metadata(d.path().join("bridge.json")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn start_on_the_saved_free_port_keeps_the_token() {
        let d = tempdir().unwrap();
        let port = free_port();
        write_config(d.path(), &Config { token: TOKEN.into(), port }).unwrap();
        let started = start(d.path(), port).unwrap();
        assert_eq!((started.cfg.port, started.cfg.token.as_str(), started.moved_from), (port, TOKEN, None));
    }

    #[test]
    fn start_back_on_the_preferred_port_after_a_move_replaces_the_token() {
        let d = tempdir().unwrap();
        let preferred = free_port();
        let elsewhere = free_port();
        write_config(d.path(), &Config { token: TOKEN.into(), port: elsewhere }).unwrap();
        let started = start(d.path(), preferred).unwrap();
        assert_eq!((started.cfg.port, started.moved_from), (preferred, Some(elsewhere)));
        assert_ne!(started.cfg.token, TOKEN);
    }

    #[test]
    fn start_without_a_saved_config_creates_one_and_reports_no_move() {
        let d = tempdir().unwrap();
        let port = free_port();
        let started = start(d.path(), port).unwrap();
        assert_eq!((started.cfg.port, started.moved_from), (port, None));
        assert_eq!(saved(d.path())["token"], started.cfg.token.as_str());
    }

    #[test]
    fn config_file_is_0600_even_over_a_leftover_temp_file_or_symlink() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempdir().unwrap();
        let tmp = d.path().join("bridge.json.tmp");
        fs::write(&tmp, "old").unwrap();
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o644)).unwrap();
        write_config(d.path(), &cfg()).unwrap();
        let mode = fs::metadata(d.path().join("bridge.json")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let outside = tempdir().unwrap();
        let target = outside.path().join("victim");
        fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, &tmp).unwrap();
        write_config(d.path(), &cfg()).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
    }

    #[test]
    fn config_debug_output_hides_the_token() {
        let shown = format!("{:?}", cfg());
        assert!(!shown.contains(TOKEN) && shown.contains("5000"), "{shown}");
    }

    #[test]
    fn constant_time_eq_matches_only_equal_slices() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
    }

    #[test]
    fn connect_command_has_the_expected_shape() {
        let c = connect_command(&Config { token: "tok".into(), port: 47821 });
        assert_eq!(
            c,
            "claude mcp remove margin >/dev/null 2>&1; claude mcp add --transport http margin http://127.0.0.1:47821/mcp --header \"Authorization: Bearer tok\""
        );
    }

    fn http(port: u16, token: Option<&str>, body: &str) -> (u16, String) {
        http_with(port, token, "", body)
    }

    /// `extra` is raw header lines, each ending in CRLF.
    fn http_with(port: u16, token: Option<&str>, extra: &str, body: &str) -> (u16, String) {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        let auth = token.map(|t| format!("Authorization: Bearer {t}\r\n")).unwrap_or_default();
        let req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}{extra}Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        s.write_all(req.as_bytes()).unwrap();
        let mut raw = String::new();
        s.read_to_string(&mut raw).unwrap();
        let status = raw.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, raw.split("\r\n\r\n").nth(1).unwrap_or("").to_string())
    }

    #[test]
    fn real_socket_serves_initialize_tools_list_and_tools_call() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("a.txt"), "over the wire").unwrap();
        let (server, port) = bind(0).unwrap();
        let cfg = Config { token: TOKEN.into(), port };
        let ui = Arc::new(ui_for(&root));
        std::thread::spawn({
            let (cfg, ui) = (cfg.clone(), ui.clone());
            move || serve(server, cfg, ui, Arc::new(|_| {}), Arc::new(|_| {}))
        });

        let init = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}});
        assert_eq!(http(port, None, &init.to_string()).0, 401);
        let (status, body) = http(port, Some(TOKEN), &init.to_string());
        assert_eq!(status, 200);
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["result"]["protocolVersion"], "2025-06-18");

        let list = json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"});
        let (_, body) = http(port, Some(TOKEN), &list.to_string());
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["result"]["tools"].as_array().unwrap().len(), 5);

        let read = json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": {"name": "margin_read_file", "arguments": {"path": "a.txt"}}});
        let (_, body) = http(port, Some(TOKEN), &read.to_string());
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["result"]["structuredContent"]["content"], "over the wire");

        let note = json!({"jsonrpc": "2.0", "method": "notifications/initialized"});
        assert_eq!(http(port, Some(TOKEN), &note.to_string()).0, 202);
    }

    // --- activity record ---------------------------------------------------------------------

    /// Runs `body` through `handle` with headers `h` and returns the status and every name `seen` got.
    fn seen_by(h: &[(String, String)], body: &[u8], ui: &Mutex<UiState>) -> (u16, Vec<String>) {
        let seen = Mutex::new(Vec::<String>::new());
        let record = |label: &str| seen.lock().unwrap().push(label.to_string());
        let r = handle(&Request { method: "POST", path: "/mcp", headers: h, body }, &cfg(), ui, &|_| {}, &record);
        (r.status, seen.into_inner().unwrap())
    }

    #[test]
    fn rejected_requests_are_never_recorded_as_activity() {
        let ui = Mutex::new(UiState::default());
        let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}).to_string();
        let host = ("Host".to_string(), "127.0.0.1:5000".to_string());
        let bearer = |t: &str| ("Authorization".to_string(), format!("Bearer {t}"));
        type Case<'a> = (&'a str, Vec<(String, String)>, u16);
        let rejected: Vec<Case> = vec![
            ("no token", vec![host.clone()], 401),
            ("wrong token", vec![host.clone(), bearer("nope")], 401),
            ("token without Bearer", vec![host.clone(), ("Authorization".into(), TOKEN.into())], 401),
            ("no host", vec![bearer(TOKEN)], 403),
            ("foreign host", vec![("Host".into(), "evil.example:5000".into()), bearer(TOKEN)], 403),
            ("wrong port", vec![("Host".into(), "127.0.0.1:6000".into()), bearer(TOKEN)], 403),
            ("web page origin", headers(&[("Origin", "https://evil.example")]), 403),
            ("local page without the token", vec![host.clone(), ("Origin".into(), "http://localhost:3000".into())], 401),
        ];
        for (what, h, want) in rejected {
            let (status, seen) = seen_by(&h, ping.as_bytes(), &ui);
            assert_eq!((status, seen.len()), (want, 0), "{what}");
        }
    }

    #[test]
    fn authenticated_requests_are_recorded_by_tool_or_method_before_they_run() {
        let ui = Mutex::new(UiState::default());
        let h = headers(&[]);
        let cases = [
            (json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}).to_string(), "ping"),
            (json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "margin_get_state"}}).to_string(), "margin_get_state"),
            (json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "margin_nope"}}).to_string(), "margin_nope"),
            (json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {}}).to_string(), "tools/call"),
            (json!({"jsonrpc": "2.0", "method": "notifications/initialized"}).to_string(), "notifications/initialized"),
            ("{".to_string(), "request"),
        ];
        for (body, want) in cases {
            let (_, seen) = seen_by(&h, body.as_bytes(), &ui);
            assert_eq!(seen, [want], "{body}");
        }
    }

    #[test]
    fn another_path_or_method_is_not_recorded_even_with_the_token() {
        let ui = Mutex::new(UiState::default());
        let h = headers(&[]);
        let seen = Mutex::new(0usize);
        let record = |_: &str| *seen.lock().unwrap() += 1;
        let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}).to_string();
        let get = handle(&Request { method: "GET", path: "/mcp", headers: &h, body: b"" }, &cfg(), &ui, &|_| {}, &record);
        let other = handle(&Request { method: "POST", path: "/other", headers: &h, body: ping.as_bytes() }, &cfg(), &ui, &|_| {}, &record);
        assert_eq!((get.status, other.status, *seen.lock().unwrap()), (405, 404, 0));
    }

    #[test]
    fn recorded_names_keep_only_plain_characters_and_64_of_them() {
        let mut a = Activity::default();
        for (raw, want) in [
            ("margin_read_file", "margin_read_file"),
            ("tools/call", "tools/call"),
            ("a.b-c_d/e", "a.b-c_d/e"),
            ("evil\nname", "evil?name"),
            ("bell\u{7}\u{0}x", "bell??x"),
            ("rtl\u{202e}gnp.exe", "rtl?gnp.exe"),
            ("caf\u{e9} <b>", "caf???b?"),
        ] {
            a.record(raw, 1);
            assert_eq!(a.last_call.as_deref(), Some(want), "{raw:?}");
        }
        a.record(&format!("margin_{}", "x".repeat(200)), 1);
        assert_eq!(a.last_call.unwrap().chars().count(), MAX_LABEL_CHARS);
    }

    #[test]
    fn the_log_ages_calls_on_the_monotonic_clock_and_throttles_events_only_while_active() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        let mut log = ActivityLog::default();
        assert_eq!(log.snapshot(t0).age_ms, None);
        let first = log.record("ping", 1_000, t0).expect("the first call is a transition to active");
        assert_eq!((first.calls, first.age_ms), (1, Some(0)));
        assert!(log.record("margin_get_state", 1_100, ms(100)).is_none(), "inside 250 ms of the last event");
        assert!(log.record("margin_get_state", 1_249, ms(249)).is_none());
        let due = log.record("margin_read_file", 1_250, ms(250)).expect("250 ms after the last event");
        assert_eq!((due.calls, due.last_call.as_deref()), (4, Some("margin_read_file")));
        assert!(log.record("ping", 1_300, ms(300)).is_none());
        let now = log.snapshot(ms(1_300));
        assert_eq!((now.calls, now.age_ms, now.last_at_ms), (5, Some(1_000), Some(1_300)), "the command returns the full count");
        // Back after the active window lapsed: a transition, sent at once even right after an event.
        let mut log = ActivityLog::default();
        log.record("ping", 0, t0);
        log.last_emit = Some(ms(60_000));
        assert!(log.record("ping", 60_100, ms(60_100)).is_some());
    }

    #[test]
    fn the_recorder_counts_first_and_emits_the_counted_record_when_due() {
        let log = Arc::new(Mutex::new(ActivityLog::default()));
        let sent = Arc::new(Mutex::new(Vec::<Activity>::new()));
        let seen = recorder(log.clone(), {
            let sent = sent.clone();
            move |a| sent.lock().unwrap().push(a)
        });
        seen("margin_open_file");
        seen("margin_focus_file");
        let sent = sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1, "the second call lands inside the throttle window");
        assert_eq!((sent[0].calls, sent[0].last_call.as_deref()), (1, Some("margin_open_file")));
        assert!(sent[0].last_at_ms.is_some_and(|t| t > 0));
        let now = log.lock().unwrap().snapshot(Instant::now());
        assert_eq!((now.calls, now.last_call.as_deref()), (2, Some("margin_focus_file")));
    }

    #[test]
    fn activity_counts_calls_and_keeps_only_the_last_name_and_time() {
        let mut a = Activity::default();
        assert_eq!((a.calls, a.last_call.clone(), a.last_at_ms), (0, None, None));
        a.record("margin_open_file", 1_000);
        a.record("margin_read_file", 2_500);
        assert_eq!((a.calls, a.last_call.as_deref(), a.last_at_ms), (2, Some("margin_read_file"), Some(2_500)));
        a.record(&"y".repeat(100), 3_000);
        assert_eq!(a.last_call.unwrap().len(), MAX_LABEL_CHARS);
    }

    #[test]
    fn the_ui_reads_the_one_minute_active_and_five_minute_connected_windows_from_the_record() {
        assert_eq!((ACTIVE_SECS, CONNECTED_SECS), (60, 300));
        let v = serde_json::to_value(Activity::default()).unwrap();
        assert_eq!(
            v,
            json!({"lastCall": null, "lastAtMs": null, "ageMs": null, "calls": 0, "activeSecs": 60, "connectedSecs": 300})
        );
    }

    #[test]
    fn no_payload_the_ui_gets_carries_the_token() {
        let ui = Mutex::new(UiState::default());
        let activity = Mutex::new(Activity::default());
        let record = |label: &str| activity.lock().unwrap().record(label, 42);
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "margin_read_file", "arguments": {"path": TOKEN}}}).to_string();
        let h = headers(&[]);
        handle(&Request { method: "POST", path: "/mcp", headers: &h, body: body.as_bytes() }, &cfg(), &ui, &|_| {}, &record);
        let a = activity.into_inner().unwrap();
        assert_eq!(a.calls, 1);
        let status = Status { port: Some(5000), moved_from: None, moves: 0 };
        for payload in [serde_json::to_string(&a).unwrap(), serde_json::to_string(&status).unwrap()] {
            assert!(!payload.contains(TOKEN) && !payload.contains("t0ken"), "{payload}");
        }
    }

    /// Every file under `dir` with its bytes and modification time.
    fn tree_of(dir: &Path) -> Vec<(PathBuf, Vec<u8>, SystemTime)> {
        let mut out = vec![];
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                out.push((path.clone(), vec![], meta.modified().unwrap()));
                out.extend(tree_of(&path));
            } else {
                out.push((path.clone(), fs::read(&path).unwrap(), meta.modified().unwrap()));
            }
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    #[test]
    fn a_session_of_every_call_changes_nothing_but_the_activity_record_and_the_show_file_events() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::create_dir(root.join("notes")).unwrap();
        fs::write(root.join("notes/plan.md"), "plan").unwrap();
        fs::write(root.join("a.txt"), "a").unwrap();
        let ui = ui_for(&root);
        let ui_before = ui.lock().unwrap().clone();
        let tree_before = tree_of(&root);
        let opened = Mutex::new(Vec::<String>::new());
        let seen = Mutex::new(0usize);
        let open = |p: &str| opened.lock().unwrap().push(p.to_string());
        let record = |_: &str| *seen.lock().unwrap() += 1;
        let tool = |name: &str, args: Value| {
            json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}})
        };
        let bodies = [
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}),
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
            json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}),
            tool("margin_get_state", json!({})),
            tool("margin_get_state", json!({"recent": false})),
            tool("margin_read_file", json!({"path": "a.txt"})),
            tool("margin_list_notes", json!({})),
            tool("margin_open_file", json!({"path": "a.txt"})),
            tool("margin_focus_file", json!({"path": "notes/plan.md"})),
        ];
        let h = headers(&[]);
        for body in &bodies {
            let bytes = body.to_string();
            let r = handle(&Request { method: "POST", path: "/mcp", headers: &h, body: bytes.as_bytes() }, &cfg(), &ui, &open, &record);
            assert!(r.status == 200 || r.status == 202, "{body}");
        }
        assert_eq!(*seen.lock().unwrap(), bodies.len());
        assert_eq!(opened.lock().unwrap().len(), 2, "only open and focus ask the UI to show a file");
        assert_eq!(*ui.lock().unwrap(), ui_before, "the UI snapshot is only ever written by the frontend");
        assert_eq!(tree_of(&root), tree_before, "no file or folder changed");
    }

    #[test]
    fn real_socket_records_only_requests_that_pass_every_check() {
        let (server, port) = bind(0).unwrap();
        let cfg = Config { token: TOKEN.into(), port };
        let ui = Arc::new(Mutex::new(UiState::default()));
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        std::thread::spawn({
            let (cfg, ui, seen) = (cfg.clone(), ui.clone(), seen.clone());
            move || serve(server, cfg, ui, Arc::new(|_| {}), Arc::new(move |l: &str| seen.lock().unwrap().push(l.to_string())))
        });
        let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"}).to_string();
        assert_eq!(http(port, None, &ping).0, 401);
        assert_eq!(http(port, Some("nope"), &ping).0, 401);
        assert_eq!(http_with(port, Some(TOKEN), "Origin: https://evil.example\r\n", &ping).0, 403);
        assert_eq!(http_with(port, None, "Origin: http://localhost:8000\r\n", &ping).0, 401);
        assert!(seen.lock().unwrap().is_empty(), "a page probing the port is not activity");
        assert_eq!(http(port, Some(TOKEN), &ping).0, 200);
        assert_eq!(*seen.lock().unwrap(), ["ping"]);
    }

    // --- reads on a large tree ---------------------------------------------------------------

    use crate::notes_ops::is_note_path;
    use crate::perf_tree;

    fn large_ui() -> Mutex<UiState> {
        let root = perf_tree::large().root();
        Mutex::new(UiState {
            root: Some(root.to_string_lossy().into_owned()),
            selected: Some(root.join("repo-007/src/mod1/f3.rs").to_string_lossy().into_owned()),
            ..Default::default()
        })
    }

    /// Timings of each part of `margin_get_state` and `margin_list_notes` on the large tree. A report,
    /// not a check: `cargo test --lib profile_reads -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn profile_reads_on_the_large_tree() {
        let tree = perf_tree::large();
        let root = tree.root().to_string_lossy().into_owned();
        let ui = large_ui();
        let snap = ui.lock().unwrap().clone();
        let hide = crate::hidden::current();
        let ms = |d: Duration| d.as_secs_f64() * 1000.0;
        println!(
            "tree: {} visible files ({} notes), {} under node_modules/target, built in {:.0} ms",
            tree.visible_files, tree.notes, tree.skipped_files, ms(tree.build)
        );
        for (tool, flag) in [("margin_get_state", "recent_stale"), ("margin_list_notes", "stale")] {
            let t = Instant::now();
            let out = structured(call(&ui, tool, json!({})));
            println!("tools/call {tool}, cold: {:.1} ms, {flag} {}", ms(t.elapsed()), out[flag]);
        }
        let t = Instant::now();
        settled(&ui, "margin_get_state", json!({}), "recent_stale", Duration::from_secs(60));
        println!("first walk finished {:.0} ms after the cold calls returned", ms(t.elapsed()));
        let first = Instant::now();
        fs_ops::recent_files(&root, 10, true, 0.0, &hide, false).unwrap();
        println!("recent_files(limit 10), first call: {:.1} ms", ms(first.elapsed()));
        let rows = [
            ("recent_files(limit 10, respect ignore)", perf_tree::median(5, || drop(fs_ops::recent_files(&root, 10, true, 0.0, &hide, false)))),
            ("recent_files(limit 0, respect ignore)", perf_tree::median(5, || drop(fs_ops::recent_files(&root, 0, true, 0.0, &hide, false)))),
            ("recent_files(limit 0, no ignore)", perf_tree::median(5, || drop(fs_ops::recent_files(&root, 0, false, 0.0, &hide, false)))),
            ("git_repo_state, uncached", perf_tree::median(5, || drop(git_repo_state(&snap, &root, &recent_cache::Cache::new(recent_cache::LIMITS))))),
            ("git_repo_state, cached", {
                let cache = recent_cache::Cache::new(recent_cache::LIMITS);
                git_repo_state(&snap, &root, &cache);
                perf_tree::median(5, || drop(git_repo_state(&snap, &root, &cache)))
            }),
            ("tools/call margin_get_state", perf_tree::median(5, || drop(call(&ui, "margin_get_state", json!({})))))  ,
            ("tools/call margin_list_notes", perf_tree::median(5, || drop(call(&ui, "margin_list_notes", json!({}))))),
            ("tools/list", perf_tree::median(5, || {
                let body = json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"});
                drop(post(&headers(&[]), &body, &ui, &Mutex::new(vec![])));
            })),
        ];
        for (what, t) in rows {
            println!("{what}: median {:.2} ms", ms(t));
        }
        std::thread::sleep(recent_cache::LIMITS.ttl);
        let t = Instant::now();
        let out = structured(call(&ui, "margin_get_state", json!({})));
        println!("tools/call margin_get_state after the TTL: {:.2} ms, recent_stale {}", ms(t.elapsed()), out["recent_stale"]);
        let walked = fs_ops::recent_files(&root, 0, true, 0.0, &hide, false).unwrap();
        let unfiltered = fs_ops::recent_files(&root, 0, false, 0.0, &hide, false).unwrap();
        println!(
            "files listed: {} respecting ignore, {} without ({} hidden by the hide rules)",
            walked.files.len(),
            unfiltered.files.len(),
            walked.hidden
        );
    }

    fn structured(reply: Value) -> Value {
        reply["result"]["structuredContent"].clone()
    }

    /// Calls `tool` until its answer is complete (not stale), at most for `limit`.
    fn settled(ui: &Mutex<UiState>, tool: &str, args: Value, flag: &str, limit: Duration) -> Value {
        let started = Instant::now();
        loop {
            let out = structured(call(ui, tool, args.clone()));
            if out[flag] != json!(true) || started.elapsed() > limit {
                return out;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn paths(list: &Value) -> Vec<String> {
        list.as_array().unwrap().iter().map(|e| e["path"].as_str().unwrap().to_string()).collect()
    }

    const WARM_LIMIT: Duration = Duration::from_millis(50);

    #[test]
    fn get_state_and_list_notes_answer_a_large_tree_warm_in_under_50_ms() {
        let ui = large_ui();
        settled(&ui, "margin_get_state", json!({}), "recent_stale", Duration::from_secs(60));
        settled(&ui, "margin_list_notes", json!({}), "stale", Duration::from_secs(60));
        let state = perf_tree::median(5, || drop(call(&ui, "margin_get_state", json!({}))));
        let notes = perf_tree::median(5, || drop(call(&ui, "margin_list_notes", json!({}))));
        assert!(state < WARM_LIMIT, "margin_get_state median {state:?}");
        assert!(notes < WARM_LIMIT, "margin_list_notes median {notes:?}");
    }

    #[test]
    fn fresh_answers_on_a_large_tree_match_a_direct_walk_field_for_field() {
        let tree = perf_tree::large();
        let root = tree.root().to_string_lossy().into_owned();
        let ui = large_ui();
        let hide = crate::hidden::current();
        let state = settled(&ui, "margin_get_state", json!({}), "recent_stale", Duration::from_secs(60));
        let want: Vec<String> = fs_ops::recent_files(&root, 10, true, 0.0, &hide, false).unwrap().files.into_iter().map(|e| e.path).collect();
        assert_eq!(paths(&state["recent_changed"]), want, "the 10 newest, newest first");
        let first = &state["recent_changed"][0];
        assert!(first["modified"].is_number() && first["age_seconds"].is_number());
        assert_eq!(state["git"]["branch"], "main");
        assert_eq!(state["git"]["repo"], tree.root().join("repo-007").to_string_lossy().as_ref());

        let notes = settled(&ui, "margin_list_notes", json!({}), "stale", Duration::from_secs(60));
        let all = fs_ops::recent_files(&root, 0, true, 0.0, &hide, false).unwrap().files;
        let want: Vec<&fs_ops::Entry> = all.iter().filter(|e| is_note_path(Path::new(&e.path))).collect();
        assert_eq!(want.len(), tree.notes);
        let got = notes["notes"].as_array().unwrap();
        assert_eq!(got.len(), MAX_NOTES);
        assert_eq!(notes["truncated"], true, "360 notes, 200 shown");
        for (g, w) in got.iter().zip(&want) {
            assert_eq!((g["path"].as_str().unwrap(), g["size"].as_u64().unwrap(), g["modified"].as_f64().unwrap()), (w.path.as_str(), w.size, w.mtime));
        }
        let ages: Vec<f64> = got.iter().map(|n| n["modified"].as_f64().unwrap()).collect();
        assert!(ages.windows(2).all(|w| w[0] >= w[1]), "newest first");
    }

    #[test]
    fn the_large_tree_answers_leave_out_ignored_skipped_and_hidden_files() {
        let ui = large_ui();
        let notes = settled(&ui, "margin_list_notes", json!({"dir": "repo-003"}), "stale", Duration::from_secs(60));
        assert_eq!(notes["notes"].as_array().unwrap().len(), perf_tree::NOTES_PER_REPO);
        let state = settled(&ui, "margin_get_state", json!({}), "recent_stale", Duration::from_secs(60));
        for p in paths(&state["recent_changed"]) {
            for junk in ["/node_modules/", "/target/", "/.git/", ".DS_Store", "build.log"] {
                assert!(!p.contains(junk), "{p}");
            }
        }
    }

    #[test]
    fn get_state_with_recent_false_skips_the_list_and_keeps_the_rest() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("a.md"), "a").unwrap();
        let ui = Mutex::new(UiState { root: Some(root.to_string_lossy().into_owned()), dirty: true, ..Default::default() });
        let s = structured(call(&ui, "margin_get_state", json!({"recent": false})));
        assert!(s.get("recent_changed").is_none(), "{s}");
        assert_eq!((s["root"].clone(), s["note_has_unsaved_edits"].clone()), (json!(root.to_string_lossy()), json!(true)));
        let full = structured(fresh_reply(&ui, "margin_get_state", json!({"recent": true})));
        assert_eq!(full["recent_changed"].as_array().unwrap().len(), 1);
        assert_eq!(full["recent_stale"], false);
        assert!(is_tool_error(&call(&ui, "margin_get_state", json!({"recent": "no"}))), "a non-boolean is refused");
    }

    #[test]
    fn get_state_schema_documents_the_optional_recent_flag() {
        let tools = tool_definitions();
        let state = &tools[0];
        assert_eq!(state["name"], "margin_get_state");
        assert_eq!(state["inputSchema"]["properties"]["recent"]["type"], "boolean");
        assert!(state["inputSchema"].get("required").is_none(), "recent is optional");
    }

    #[test]
    fn list_notes_reports_freshness() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("a.md"), "a").unwrap();
        let n = settled(&ui_for(&root), "margin_list_notes", json!({}), "stale", Duration::from_secs(10));
        assert_eq!((n["stale"].clone(), n["truncated"].clone()), (json!(false), json!(false)));
        assert!(n["age_ms"].is_u64(), "{n}");
    }

    #[test]
    fn a_note_written_after_the_first_answer_shows_up_within_the_refresh_bound() {
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("first.md"), "1").unwrap();
        let ui = ui_for(&root);
        assert_eq!(structured(fresh_reply(&ui, "margin_list_notes", json!({})))["notes"].as_array().unwrap().len(), 1);
        fs::write(root.join("second.md"), "2").unwrap();
        // TTL, then one walk; the slack covers a suite that saturates the disk while it runs.
        let bound = recent_cache::LIMITS.ttl + recent_cache::LIMITS.cold_wait + Duration::from_secs(10);
        let started = Instant::now();
        let (notes, recent) = loop {
            let notes = paths(&structured(call(&ui, "margin_list_notes", json!({})))["notes"]);
            let recent = paths(&structured(call(&ui, "margin_get_state", json!({})))["recent_changed"]);
            let want = root.join("second.md").to_string_lossy().into_owned();
            if (notes.contains(&want) && recent.contains(&want)) || started.elapsed() > bound {
                break (notes, recent);
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        assert_eq!(notes.len(), 2, "{notes:?} after {:?}", started.elapsed());
        assert_eq!(recent.len(), 2, "{recent:?}");
        assert!(notes[0].ends_with("second.md"), "newest first");
    }

    #[test]
    fn a_new_root_is_answered_from_its_own_files() {
        let (a, b) = (tempdir().unwrap(), tempdir().unwrap());
        let (a, b) = (fs::canonicalize(a.path()).unwrap(), fs::canonicalize(b.path()).unwrap());
        fs::write(a.join("in-a.md"), "a").unwrap();
        fs::write(b.join("in-b.md"), "b").unwrap();
        let ui = ui_for(&a);
        assert!(paths(&structured(fresh_reply(&ui, "margin_get_state", json!({})))["recent_changed"])[0].ends_with("in-a.md"));
        ui.lock().unwrap().root = Some(b.to_string_lossy().into_owned());
        let recent = paths(&structured(fresh_reply(&ui, "margin_get_state", json!({})))["recent_changed"]);
        let notes = paths(&structured(fresh_reply(&ui, "margin_list_notes", json!({})))["notes"]);
        assert_eq!(recent, [b.join("in-b.md").to_string_lossy()]);
        assert_eq!(notes, [b.join("in-b.md").to_string_lossy()]);
    }

    #[test]
    fn lists_never_follow_a_symlink_out_of_the_root() {
        let (d, outside) = (tempdir().unwrap(), tempdir().unwrap());
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("inside.md"), "i").unwrap();
        fs::write(outside.path().join("escaped.md"), "e").unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("linkdir")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("escaped.md"), root.join("link.md")).unwrap();
        let ui = ui_for(&root);
        let want = [root.join("inside.md").to_string_lossy().into_owned()];
        assert_eq!(paths(&structured(fresh_reply(&ui, "margin_list_notes", json!({})))["notes"]), want);
        assert_eq!(paths(&structured(fresh_reply(&ui, "margin_get_state", json!({})))["recent_changed"]), want);
        assert!(is_tool_error(&call(&ui, "margin_list_notes", json!({"dir": "linkdir"}))));
    }

    #[test]
    fn the_freshness_fields_report_the_listing_the_cache_served() {
        use recent_cache::{Cache, LIMITS, Limits, Listing};
        let d = tempdir().unwrap();
        let root = fs::canonicalize(d.path()).unwrap();
        fs::write(root.join("a.md"), "a").unwrap();
        let entry = fs_ops::stat(&root.join("a.md").to_string_lossy()).unwrap();
        let listing = Listing { recent: vec![entry.clone()], notes: vec![entry], notes_total: 1, truncated: true };
        let walker: Arc<recent_cache::Walker> = Arc::new(move |_: &str, _: &crate::hidden::Matcher, _: &Limits, _: &std::sync::atomic::AtomicBool, _: &mut dyn FnMut(Listing)| {
            std::thread::sleep(Duration::from_millis(150));
            Ok(listing.clone())
        });
        let cache = Cache::with(Limits { ttl: Duration::from_secs(60), cold_wait: Duration::from_secs(5), ..LIMITS }, walker, Arc::new(|_: &str| None));
        let snap = UiState { root: Some(root.to_string_lossy().into_owned()), ..Default::default() };
        let s = get_state(&snap, true, &cache).unwrap();
        assert_eq!((s["recent_stale"].clone(), s["recent_truncated"].clone()), (json!(false), json!(true)));
        assert!(s["recent_age_ms"].as_u64().unwrap() >= 150, "{s}");
        assert_eq!(s["recent_changed"].as_array().unwrap().len(), 1);
        let n = list_notes(&root, None, &cache).unwrap();
        assert_eq!((n["stale"].clone(), n["truncated"].clone()), (json!(false), json!(true)), "a stopped walk is truncated with one note");
        assert!(n["age_ms"].as_u64().unwrap() >= 150, "{n}");
    }
}
