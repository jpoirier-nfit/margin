mod bridge;
mod fetch_error;
mod file_ops;
mod folders;
mod fs_ops;
mod git_auth;
mod git_ops;
mod hidden;
mod notes_ops;
mod pane_control;
#[cfg(target_os = "macos")]
mod pane_snapshot;
#[cfg(test)]
mod perf_tree;
mod preview;
mod recent_cache;
mod release_sys;
mod release_update;
mod search_ops;
#[cfg(target_os = "macos")]
mod trackpad;
mod web_gesture;
mod web_pane;

use file_ops::{Conflict, OpRecord};
use folders::{cache_dir, state_dir};
use fs_ops::{Entry, Recent, TextFile};
use git_ops::{Compare, GitInfo, RepoScan};
use search_ops::{ContentHit, NameHit};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Mutex, atomic::{AtomicU64, Ordering}, mpsc},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

/// Ticket of the newest content search; older ones stop walking when it moves.
static CONTENT_SEARCH: AtomicU64 = AtomicU64::new(0);

/// Ticket of the newest repository listing; any newer listing or repository lookup stops older ones.
static REPO_SCAN: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
struct WatchState(Mutex<Option<RecommendedWatcher>>);

/// Runs blocking filesystem or git work off the async runtime so it cannot starve other commands.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("task: {e}"))?
}

#[tauri::command]
async fn canonicalize_path(path: String) -> Result<String, String> {
    fs_ops::canonicalize(&path)
}

/// The home folder path only, for showing paths in `~` form.
#[tauri::command]
async fn home_dir() -> Option<String> {
    fs_ops::home_dir()
}

#[tauri::command]
async fn stat_path(path: String) -> Result<Entry, String> {
    fs_ops::stat(&path)
}

#[tauri::command]
async fn list_dir(path: String, respect_ignore: bool) -> Result<Vec<Entry>, String> {
    blocking(move || fs_ops::list_dir(&path, respect_ignore, &hidden::current())).await
}

#[tauri::command]
async fn recent_files(
    root: String,
    limit: usize,
    respect_ignore: bool,
    since: Option<f64>,
    reveal_hidden: Option<bool>,
) -> Result<Recent, String> {
    blocking(move || {
        let reveal = reveal_hidden.unwrap_or(false);
        fs_ops::recent_files(&root, limit, respect_ignore, since.unwrap_or(0.0), &hidden::current(), reveal)
    })
    .await
}

/// Replaces the hide-system-files settings every list consults. Display only: nothing on disk changes.
#[tauri::command]
fn set_hidden_patterns(spec: hidden::Spec) {
    hidden::set_current(&spec);
}

#[tauri::command]
async fn git_status(root: String) -> HashMap<String, String> {
    blocking(move || Ok(fs_ops::git_status(&root, &hidden::current())))
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn read_text(path: String, max_bytes: u64) -> Result<TextFile, String> {
    fs_ops::read_text(&path, max_bytes)
}

#[tauri::command]
async fn read_hex(path: String, max_bytes: u64) -> Result<String, String> {
    fs_ops::read_hex(&path, max_bytes)
}

/// Lets the asset protocol serve `path` to the preview's image, video or audio element and returns the canonical
/// path the element must name (see `preview.rs`).
#[tauri::command]
async fn allow_media<R: tauri::Runtime>(app: AppHandle<R>, path: String) -> Result<String, String> {
    preview::allow_media(&path, &state_dir(), &app.asset_protocol_scope())
}

/// Lets the preview's PDF frame show `path` and returns the canonical path the frame names (see `preview.rs`).
#[tauri::command]
async fn allow_pdf(path: String) -> Result<String, String> {
    preview::allow_pdf(&path, &state_dir())
}

/// Keeps the state folder (`bridge.json`) out of the asset scope for the whole session.
fn keep_state_out_of_assets<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    preview::keep_state_out(&app.asset_protocol_scope(), &state_dir())
}

#[tauri::command]
async fn git_info(root: String) -> GitInfo {
    blocking(move || Ok(git_ops::info(&root))).await.unwrap_or_default()
}

/// The repository holding `path`, found by walking up. Also stops a running repository listing,
/// because the selection it was started for has moved on.
#[tauri::command]
async fn git_repo_root(path: String) -> Option<String> {
    REPO_SCAN.fetch_add(1, Ordering::SeqCst);
    blocking(move || Ok(git_ops::find_repo_root(&path))).await.unwrap_or_default()
}

/// Repositories below `root`, bounded in depth, count and folders visited.
#[tauri::command]
async fn git_repos_under(root: String) -> Result<RepoScan, String> {
    let ticket = REPO_SCAN.fetch_add(1, Ordering::SeqCst) + 1;
    blocking(move || git_ops::repos_under(&root, &|| REPO_SCAN.load(Ordering::SeqCst) != ticket)).await
}

/// Stops a running repository listing.
#[tauri::command]
async fn git_cancel_repo_scan() {
    REPO_SCAN.fetch_add(1, Ordering::SeqCst);
}

/// A token that changes when HEAD, a ref, the index or the last fetch changes.
#[tauri::command]
async fn git_fingerprint(repo: String) -> String {
    blocking(move || Ok(git_ops::fingerprint(&repo))).await.unwrap_or_default()
}

#[tauri::command]
async fn git_compare(
    root: String,
    base: String,
    compare: Option<String>,
    since_fork: bool,
) -> Result<Compare, String> {
    blocking(move || git_ops::compare(&root, &base, compare.as_deref(), since_fork, &hidden::current())).await
}

#[tauri::command]
async fn git_file_diff(
    root: String,
    base_sha: String,
    compare: Option<String>,
    path: String,
    old_path: Option<String>,
) -> Result<String, String> {
    blocking(move || git_ops::file_diff(&root, &base_sha, compare.as_deref(), &path, old_path.as_deref())).await
}

/// `sign_in` is the owner's sign-in settings, sent only when a login retry is wanted.
#[tauri::command]
async fn git_fetch(root: String, sign_in: Option<git_auth::AuthConfig>) -> Result<(), fetch_error::FetchFailure> {
    tauri::async_runtime::spawn_blocking(move || match sign_in {
        Some(cfg) => git_auth::fetch_signing_in(&root, &cfg, &git_auth::SystemHost),
        None => git_ops::fetch(&root),
    })
    .await
    .map_err(|e| fetch_error::classify(&format!("task: {e}"), None, false))?
}

#[derive(serde::Serialize)]
struct RouteTest {
    ok: bool,
    detail: String,
}

/// Runs one sign-in route against the repository's host without fetching. Never returns a token.
#[tauri::command]
async fn git_auth_test(root: String, route: git_auth::Route, config: git_auth::AuthConfig) -> Result<RouteTest, String> {
    blocking(move || {
        let target = git_auth::sign_in_target(&git_ops::Git::new(&root), &config)?;
        let (ok, detail) = git_auth::test_route(route, &config, &target, &git_auth::SystemHost);
        Ok(RouteTest { ok, detail })
    })
    .await
}

#[tauri::command]
async fn create_folder(root: String, parent: String, name: String) -> Result<String, String> {
    file_ops::OPEN_ROOTS.writable(&root)?;
    notes_ops::create_folder(&root, &parent, &name)
}

#[tauri::command]
async fn create_note(root: String, parent: String, name: String) -> Result<String, String> {
    file_ops::OPEN_ROOTS.writable(&root)?;
    notes_ops::create_note(&root, &parent, &name)
}

#[tauri::command]
async fn save_note(
    root: String,
    path: String,
    content: String,
    expected_mtime: Option<f64>,
    force: bool,
) -> Result<f64, String> {
    file_ops::OPEN_ROOTS.writable(&root)?;
    notes_ops::save_note(&root, &path, &content, expected_mtime, force)
}

/// The File operations settings, sent by the UI with every call. A switch that is off refuses.
#[derive(serde::Deserialize, Clone, Copy, Default)]
#[serde(default, rename_all = "camelCase")]
struct FileOpsFlags {
    master: bool,
    r#move: bool,
    copy: bool,
    rename: bool,
    new_folder: bool,
    trash: bool,
    new_file_any_type: bool,
}

impl FileOpsFlags {
    fn require(&self, feature: bool, label: &str) -> Result<(), String> {
        if !self.master {
            Err("File operations are disabled in Settings.".into())
        } else if !feature {
            Err(format!("{label} is disabled in Settings."))
        } else {
            Ok(())
        }
    }

    /// Undo and creating a file need only the master switch.
    fn require_master(&self) -> Result<(), String> {
        self.require(true, "")
    }
}

async fn off_main<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("file operation: {e}"))?
}

#[tauri::command]
async fn file_ops_move(
    root: String,
    sources: Vec<String>,
    dest_dir: String,
    conflict: Conflict,
    flags: FileOpsFlags,
) -> Result<OpRecord, String> {
    flags.require(flags.r#move, "Moving")?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::move_items(&root, &sources, &dest_dir, conflict)).await
}

#[tauri::command]
async fn file_ops_copy(
    root: String,
    sources: Vec<String>,
    dest_dir: String,
    conflict: Conflict,
    flags: FileOpsFlags,
) -> Result<OpRecord, String> {
    flags.require(flags.copy, "Copying")?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::copy_items(&root, &sources, &dest_dir, conflict)).await
}

#[tauri::command]
async fn file_ops_duplicate(root: String, path: String, flags: FileOpsFlags) -> Result<OpRecord, String> {
    flags.require(flags.copy, "Copying")?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::duplicate(&root, &path)).await
}

#[tauri::command]
async fn file_ops_rename(root: String, path: String, new_name: String, flags: FileOpsFlags) -> Result<OpRecord, String> {
    flags.require(flags.rename, "Renaming")?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::rename(&root, &path, &new_name)).await
}

#[tauri::command]
async fn file_ops_create_folder(root: String, parent: String, name: String, flags: FileOpsFlags) -> Result<OpRecord, String> {
    flags.require(flags.new_folder, "New folder")?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::create_folder(&root, &parent, &name)).await
}

/// Notes only unless "any file type" is on in Settings.
#[tauri::command]
async fn file_ops_create_file(root: String, parent: String, name: String, flags: FileOpsFlags) -> Result<OpRecord, String> {
    flags.require_master()?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::create_file(&root, &parent, &name, flags.new_file_any_type)).await
}

#[tauri::command]
async fn file_ops_trash(root: String, paths: Vec<String>, flags: FileOpsFlags) -> Result<OpRecord, String> {
    flags.require(flags.trash, "Move to Trash")?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::trash_items(&root, &paths)).await
}

/// Undo: puts a trashed item back. Needs only the master switch.
#[tauri::command]
async fn file_ops_restore(
    root: String,
    trashed: String,
    original: String,
    conflict: Option<Conflict>,
    flags: FileOpsFlags,
) -> Result<OpRecord, String> {
    flags.require_master()?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::restore_from_trash(&root, &trashed, &original, conflict)).await
}

/// Undo: moves an item back to the exact path it came from. Needs only the master switch.
#[tauri::command]
async fn file_ops_move_exact(root: String, from: String, to: String, flags: FileOpsFlags) -> Result<OpRecord, String> {
    flags.require_master()?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::move_exact(&root, &from, &to)).await
}

/// Undo of a copy, a create or a put-back: trashes what that action made. Needs only the master
/// switch, so undo still works when the Move to Trash switch is off.
#[tauri::command]
async fn file_ops_trash_for_undo(root: String, paths: Vec<String>, flags: FileOpsFlags) -> Result<OpRecord, String> {
    flags.require_master()?;
    file_ops::OPEN_ROOTS.writable(&root)?;
    off_main(move || file_ops::trash_items(&root, &paths)).await
}

#[tauri::command]
async fn search_names(
    root: String,
    query: String,
    limit: usize,
    respect_ignore: bool,
) -> Result<Vec<NameHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_ops::search_names(&root, &query, limit, respect_ignore, &hidden::current())
    })
    .await
    .map_err(|e| format!("search: {e}"))?
}

#[tauri::command]
async fn search_contents(
    root: String,
    query: String,
    regex: bool,
    case_sensitive: bool,
    limit: usize,
    respect_ignore: bool,
) -> Result<Vec<ContentHit>, String> {
    // A newer search supersedes this one: its walk stops at the next file.
    let ticket = CONTENT_SEARCH.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let cancelled = || CONTENT_SEARCH.load(Ordering::SeqCst) != ticket;
        search_ops::search_contents(
            &root, &query, regex, case_sensitive, limit, respect_ignore, &hidden::current(), &cancelled,
        )
    })
    .await
    .map_err(|e| format!("search: {e}"))?
}

/// The updater's status file (see scripts/status.sh), or null when no update has run.
#[tauri::command]
async fn update_status() -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(state_dir().join("update-status.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

/// The local updater's script, only in a build the local updater made (`scripts/auto-update.sh` sets
/// `MARGIN_SRC_DIR`). A release build is made in a checkout too, and on a self-hosted runner that checkout
/// stays, so the build's own source folder never makes it local: that left released copies in local mode,
/// where Check for update showed nothing.
fn script_for(src_dir: Option<&str>) -> Option<std::path::PathBuf> {
    src_dir.map(|repo| Path::new(repo).join("../scripts/agent.sh"))
}

fn agent_script() -> Option<std::path::PathBuf> {
    script_for(option_env!("MARGIN_SRC_DIR"))
}

/// Whether this build was made by the local updater from a checkout that is still there, so it follows that checkout's `main`.
fn has_local_updater() -> bool {
    agent_script().is_some_and(|s| s.is_file())
}

/// "local" when `script` (the local updater) exists, "release" when this build updates from GitHub releases.
fn mode_for(script: Option<&Path>) -> &'static str {
    if script.is_some_and(Path::is_file) { "local" } else { "release" }
}

#[tauri::command]
fn update_mode() -> &'static str {
    mode_for(agent_script().as_deref())
}

/// Asks the updater to compare `main` with the installed build and update if they differ.
#[tauri::command]
async fn check_for_update() -> Result<(), String> {
    start_update_check(agent_script().as_deref())
}

fn running_version() -> Result<release_update::Version, String> {
    release_update::Version::parse(env!("CARGO_PKG_VERSION")).ok_or_else(|| "This build has no X.Y.Z version.".to_string())
}

/// This process's release installs: one at a time, none after one finished.
static RELEASE: release_update::Session = release_update::Session::new();

/// Compares the latest published GitHub release with this build, or reports an install waiting for a restart.
#[tauri::command]
async fn check_release() -> Result<release_update::Check, String> {
    blocking(|| release_update::check(&RELEASE, &release_sys::github(), running_version()?)).await
}

/// Downloads, verifies and installs the release `tag` the owner confirmed over the running bundle. It
/// fetches the release again and refuses unless `tag` is still the latest published one; the download
/// URLs come from the pinned template, never from the window. Emits `release-update` with each phase and
/// returns the installed version.
#[tauri::command]
async fn install_release(app: AppHandle, tag: String) -> Result<String, String> {
    if has_local_updater() {
        return Err("This copy follows a local checkout: Check for update builds main instead.".into());
    }
    let ticket = RELEASE.begin()?;
    blocking(move || {
        let net = release_sys::github();
        let release = release_update::confirmed_release(&net, running_version()?, &tag)?;
        let exe = std::env::current_exe().map_err(|e| format!("Could not find the running app: {e}."))?;
        let paths = release_update::Paths {
            dest: release_update::destination(&exe)?,
            previous: state_dir().join("previous/Margin.app"),
            work_root: cache_dir().join("release-update"),
        };
        let progress = |phase| {
            let _ = app.emit("release-update", phase);
        };
        release_update::install(&net, &release_sys::System, &release, &paths, &progress)?;
        record_release_install(&release.tag);
        RELEASE.finish(&ticket, release_update::Installed { dest: paths.dest, version: release.version });
        Ok(release.version.to_string())
    })
    .await
}

/// Records the installed tag and an `ok` status the new copy shows after it starts. Best effort: the
/// install has already happened.
fn record_release_install(tag: &str) {
    let dir = state_dir();
    let _ = std::fs::write(dir.join("installed-release"), format!("{tag}\n"));
    let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or_default();
    let status = serde_json::json!({ "state": "ok", "rev": tag, "message": format!("Updated to {tag}"), "time": time });
    let tmp = dir.join("update-status.json.tmp");
    if std::fs::write(&tmp, status.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, dir.join("update-status.json"));
    }
}

/// Quits and opens the bundle a release install just replaced. Refused when no install finished.
#[tauri::command]
fn relaunch_after_update(app: AppHandle) -> Result<(), String> {
    let installed = RELEASE.installed().ok_or("No update has been installed.")?;
    release_sys::relaunch_when_gone(&installed.dest)?;
    app.exit(0);
    Ok(())
}

/// Runs the updater's `check-now`. A downloaded build has no checkout to update from.
fn start_update_check(script: Option<&Path>) -> Result<(), String> {
    let Some(script) = script.filter(|s| s.is_file()) else {
        return Err("This copy of Margin was not built from a local checkout, so it cannot update itself. \
                    Get new versions from the Releases page."
            .to_string());
    };
    let mut child = std::process::Command::new("bash")
        .arg(script)
        .arg("check-now")
        .spawn()
        .map_err(|e| format!("check-now: {e}"))?;
    // Reaped when it exits, so a finished check leaves no zombie behind.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Where the window or a frame in it may navigate: the app itself, the preview's PDF frame (`margin-pdf:`), blank frames and an address a web pane may show (`web_pane::check_url`). Anything else, such as a link
/// clicked in rendered Markdown, a web pane's redirect to another host or a web page sending a frame to a local file,
/// is refused. wry runs this for every frame and does not say which one is navigating, so the rule cannot tell the
/// main frame from a web pane's frame; `on_page_load` keeps the main frame on the app.
fn may_navigate(url: &tauri::Url, dev: bool) -> bool {
    is_app_url(url, dev) || web_pane::check_url(url.as_str()).is_ok()
}

/// The guard: whether the navigation may go ahead, calling `refused` with the notice text when it may not.
fn guard_navigation(url: &tauri::Url, dev: bool, refused: impl FnOnce(String)) -> bool {
    let ok = may_navigate(url, dev);
    if !ok {
        refused(blocked_notice(url));
    }
    ok
}

/// The longest address a `web-pane-blocked` event carries.
const BLOCKED_URL_CHARS: usize = 300;

/// Runs a refused navigation past the UI, which shows it in the web pane in front.
fn blocked_notice(url: &tauri::Url) -> String {
    url.as_str().chars().take(BLOCKED_URL_CHARS).collect()
}

/// Whether a server is listening at an address a web pane may show; refused for any other address.
#[tauri::command]
async fn web_pane_probe(url: String) -> Result<bool, String> {
    blocking(move || web_pane::probe(&url)).await
}

/// The web pane whose page the pointer is over, while mouse gestures are on; null when there is none.
#[tauri::command]
fn web_pane_gestures(pane: Option<String>) {
    web_gesture::arm(pane);
}

/// The UI took the trackpad scroll in progress as a swipe: the page gets no more of it, nor its glide.
#[tauri::command]
fn claim_swipe() {
    #[cfg(target_os = "macos")]
    trackpad::claim();
}

/// The app's own page: `tauri://localhost`, or the dev server in dev mode. The main frame shows nothing else.
fn is_app_document(url: &tauri::Url, dev: bool) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" => dev && url.host_str() == Some("localhost") && url.port() == Some(1420),
        _ => false,
    }
}

/// Where the main frame goes back to when it ends up anywhere else.
fn app_home(dev: bool) -> tauri::Url {
    tauri::Url::parse(if dev { "http://localhost:1420/" } else { "tauri://localhost/" }).expect("a fixed URL")
}

/// The app's page, the preview's PDF frame or a blank frame. Tauri on macOS serves the app from `tauri://localhost`;
/// no `*.localhost` http host is the app here. `asset:` is never a frame: a document there could read every file the
/// asset protocol serves. The PDF scheme answers only PDFs the UI has shown (`preview::pdf_response`).
fn is_app_url(url: &tauri::Url, dev: bool) -> bool {
    match url.scheme() {
        preview::PDF_SCHEME => url.host_str() == Some("localhost"),
        "about" => true,
        _ => is_app_document(url, dev),
    }
}

/// Sends the main frame back to the app when a page load there shows anything else.
fn keep_main_frame_on_app(url: &tauri::Url, dev: bool, navigate: impl FnOnce(tauri::Url)) {
    if !is_app_document(url, dev) {
        navigate(app_home(dev));
    }
}

/// Paths whose changes are not worth a refresh. Branch and HEAD moves, fetches and config edits (a remote added
/// or its URL changed) inside `.git` are kept.
fn is_noise(path: &str) -> bool {
    if path.contains("/.git/") {
        let keep = path.ends_with("/.git/HEAD")
            || path.ends_with("/.git/config")
            || path.ends_with("/.git/packed-refs")
            || path.ends_with("/.git/FETCH_HEAD")
            || path.contains("/.git/refs/");
        return !keep || path.ends_with(".lock");
    }
    ["/node_modules/", "/target/"].iter().any(|s| path.contains(s))
}

/// Records a files pane's root as open, so file operations and note edits may run in it.
#[tauri::command]
async fn register_root(root: String) -> Result<(), String> {
    file_ops::OPEN_ROOTS.register(&root)
}

/// Waits for a change and collects the ones after it until none comes for `quiet`, or for `longest` in all: in a
/// folder that never goes quiet the batch must still be sent. Cut at 500 paths (`BATCH_CAP` in `gitCache.ts`). None
/// once the watcher is gone.
fn next_batch(rx: &mpsc::Receiver<String>, quiet: Duration, longest: Duration) -> Option<Vec<String>> {
    let mut paths = vec![rx.recv().ok()?];
    let start = std::time::Instant::now();
    loop {
        let left = longest.saturating_sub(start.elapsed());
        if left.is_zero() {
            break;
        }
        match rx.recv_timeout(quiet.min(left)) {
            Ok(p) => paths.push(p),
            Err(_) => break,
        }
    }
    paths.sort();
    paths.dedup();
    paths.truncate(500);
    Some(paths)
}

/// Watches `root` and emits `fs-changed` with the changed paths, batched until 300 ms pass without a change and for
/// 2 s at most (see `next_batch`). The root is recorded as open (see `register_root`).
#[tauri::command]
fn watch_root(app: AppHandle, state: State<WatchState>, root: String) -> Result<(), String> {
    file_ops::OPEN_ROOTS.register(&root)?;
    let (tx, rx) = mpsc::channel::<String>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        for path in event.paths {
            let p = path.to_string_lossy();
            if is_noise(&p) {
                continue;
            }
            let _ = tx.send(p.into_owned());
        }
    })
    .map_err(|e| format!("watcher: {e}"))?;
    watcher
        .watch(Path::new(&root), RecursiveMode::Recursive)
        .map_err(|e| format!("watch {root}: {e}"))?;

    // The thread exits when the watcher (and with it `tx`) is dropped.
    std::thread::spawn(move || {
        while let Some(paths) = next_batch(&rx, Duration::from_millis(300), Duration::from_secs(2)) {
            let _ = app.emit("fs-changed", paths);
        }
    });

    *state.0.lock().map_err(|e| e.to_string())? = Some(watcher);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED
                        | tauri_plugin_window_state::StateFlags::FULLSCREEN,
                )
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation-guard")
                .on_navigation(|webview, url| {
                    guard_navigation(url, tauri::is_dev(), |notice| {
                        let _ = webview.emit("web-pane-blocked", notice);
                    })
                })
                // Page loads are reported for the main frame only: anything but the app's page there goes back to it.
                .on_page_load(|webview, payload| {
                    // A new page of the app has no pointer over a web pane yet.
                    web_gesture::arm(None);
                    keep_main_frame_on_app(payload.url(), tauri::is_dev(), |home| {
                        let _ = webview.navigate(home);
                    })
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol(preview::PDF_SCHEME, |_ctx, request, responder| {
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn_blocking(move || responder.respond(preview::pdf_response(&path)));
        })
        .manage(WatchState::default())
        .setup(|app| {
            if let Err(e) = keep_state_out_of_assets(app.handle()) {
                eprintln!("asset scope: could not keep out the state folder: {e}");
            }
            bridge::init(app.handle());
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                if let Err(e) = web_gesture::install(&window) {
                    eprintln!("web pane gestures: {e}");
                }
                if let Err(e) = trackpad::install(&window) {
                    eprintln!("trackpad swipes: {e}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            canonicalize_path,
            home_dir,
            stat_path,
            list_dir,
            recent_files,
            set_hidden_patterns,
            git_status,
            read_text,
            read_hex,
            allow_media,
            allow_pdf,
            watch_root,
            register_root,
            create_folder,
            create_note,
            save_note,
            file_ops_move,
            file_ops_copy,
            file_ops_duplicate,
            file_ops_rename,
            file_ops_create_folder,
            file_ops_create_file,
            file_ops_trash,
            file_ops_restore,
            file_ops_move_exact,
            file_ops_trash_for_undo,
            git_info,
            git_repo_root,
            git_repos_under,
            git_cancel_repo_scan,
            git_fingerprint,
            git_compare,
            git_file_diff,
            git_fetch,
            git_auth_test,
            update_status,
            check_for_update,
            update_mode,
            check_release,
            install_release,
            relaunch_after_update,
            bridge::bridge_report_state,
            bridge::bridge_report_selection,
            bridge::bridge_status,
            bridge::bridge_activity,
            bridge::bridge_connect_command,
            bridge::bridge_agent_prompt,
            pane_control::bridge_pane_reply,
            pane_control::bridge_panes_ready,
            pane_control::bridge_report_panes,
            search_names,
            search_contents,
            web_pane_probe,
            web_pane_gestures,
            claim_swipe,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{FileOpsFlags, app_home, blocked_notice, guard_navigation, is_app_document, is_app_url, is_noise, keep_main_frame_on_app, keep_state_out_of_assets, may_navigate, state_dir, allow_media, mode_for, script_for, start_update_check};
    use std::path::Path;

    #[test]
    fn file_ops_flags_refuse_when_the_master_or_the_feature_switch_is_off() {
        let flags: FileOpsFlags = serde_json::from_value(serde_json::json!({
            "master": true, "move": true, "copy": false, "rename": true,
            "newFolder": true, "trash": true, "newFileAnyType": false
        }))
        .unwrap();
        assert!(flags.require(flags.r#move, "Moving").is_ok());
        assert_eq!(flags.require(flags.copy, "Copying").unwrap_err(), "Copying is disabled in Settings.");
        assert!(!flags.new_file_any_type);
        let off = FileOpsFlags { master: false, ..flags };
        assert_eq!(off.require(true, "").unwrap_err(), "File operations are disabled in Settings.");
        let missing: FileOpsFlags = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(missing.require(true, "").is_err(), "missing flags count as off");
    }

    #[test]
    fn undo_needs_only_the_master_switch() {
        let master_only: FileOpsFlags = serde_json::from_value(serde_json::json!({ "master": true })).unwrap();
        assert!(master_only.require(master_only.trash, "Move to Trash").is_err());
        assert!(master_only.require_master().is_ok());
        let off = FileOpsFlags { master: false, ..master_only };
        assert_eq!(off.require_master().unwrap_err(), "File operations are disabled in Settings.");
    }

    #[test]
    fn update_check_explains_a_build_without_a_checkout() {
        let err = start_update_check(Some(std::path::Path::new("/nonexistent/scripts/agent.sh"))).unwrap_err();
        assert!(err.contains("cannot update itself"), "{err}");
        assert!(start_update_check(None).unwrap_err().contains("cannot update itself"));
    }

    #[test]
    fn a_build_with_its_checkout_follows_main_and_one_without_updates_from_releases() {
        let t = tempfile::tempdir().unwrap();
        let script = t.path().join("scripts/agent.sh");
        assert_eq!(mode_for(Some(&script)), "release");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::create_dir(&script).unwrap();
        assert_eq!(mode_for(Some(&script)), "release", "a folder is not the script");
        std::fs::remove_dir(&script).unwrap();
        std::fs::write(&script, "").unwrap();
        assert_eq!(mode_for(Some(&script)), "local");
        assert_eq!(mode_for(None), "release");
    }

    #[test]
    fn only_a_build_the_local_updater_made_has_a_local_script() {
        // A release build on a self-hosted runner keeps its checkout, agent.sh included; without
        // MARGIN_SRC_DIR it still updates from releases.
        assert_eq!(script_for(None), None);
        let s = script_for(Some("/repo/src-tauri")).unwrap();
        assert_eq!(s, Path::new("/repo/src-tauri/../scripts/agent.sh"));
    }

    #[test]
    fn navigation_stays_inside_the_app() {
        let ok = |u: &str, dev: bool| is_app_url(&tauri::Url::parse(u).unwrap(), dev);
        assert!(ok("tauri://localhost/", false));
        assert!(ok("tauri://localhost/index.html", false));
        assert!(ok("about:blank", false));
        assert!(ok("about:srcdoc", false), "the PDF preview's wrapper");
        assert!(ok("http://localhost:1420/", true));
        assert!(!ok("http://localhost:1420/", false));
        assert!(!ok("http://localhost:3000/", true));
        assert!(!ok("http://localhost/", true));
        assert!(!ok("https://localhost:1420/", true));
        assert!(!ok("https://example.com/", false));
        assert!(!ok("https://localhost.example.com/", false));
        assert!(!ok("file:///etc/passwd", false));
        assert!(!ok("tauri://evil.example/", false));
        // Tauri on macOS serves the app and files from custom schemes; the http *.localhost forms are other hosts.
        for u in ["http://tauri.localhost/", "http://asset.localhost/%2Fa.pdf", "http://ipc.localhost/x", "https://tauri.localhost:8080/", "ipc://localhost/x"] {
            assert!(!ok(u, false), "{u}");
            assert!(!ok(u, true), "{u}");
        }
    }

    #[test]
    fn no_frame_goes_to_the_asset_protocol_and_the_pdf_frame_only_to_its_own_host() {
        let t = tempfile::tempdir().unwrap();
        let pdf = t.path().join("real.pdf");
        std::fs::write(&pdf, b"%PDF-1.7\n").unwrap();
        let enc = percent_encoding::utf8_percent_encode(pdf.to_str().unwrap(), percent_encoding::NON_ALPHANUMERIC).to_string();
        let ok = |u: &str, dev: bool| may_navigate(&tauri::Url::parse(u).unwrap(), dev);
        for dev in [false, true] {
            assert!(!ok(&format!("asset://localhost/{enc}"), dev));
            assert!(!ok("asset://localhost/%2Ftmp%2Fevil.html", dev));
            assert!(ok(&format!("margin-pdf://localhost/{enc}"), dev));
            assert!(ok("margin-pdf://localhost/%2Ftmp%2Fevil.html", dev), "the handler, not the guard, checks the file");
            for u in ["margin-pdf://localhostevil/x", "margin-pdf://evil/x", "margin-pdf://local/x", "http://margin-pdf.localhost/x"] {
                assert!(!ok(u, dev), "{u}");
            }
        }
    }

    #[test]
    fn the_allow_media_command_puts_the_canonical_file_in_the_app_scope_and_nothing_else() {
        let app = tauri::test::mock_app();
        let t = tempfile::tempdir().unwrap();
        let dir = std::fs::canonicalize(t.path()).unwrap();
        std::fs::write(dir.join("real.png"), b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0").unwrap();
        std::os::unix::fs::symlink("real.png", dir.join("rel.png")).unwrap();
        std::fs::write(dir.join("notes.txt"), b"secret").unwrap();
        let scope = tauri::Manager::asset_protocol_scope(app.handle());
        assert!(!scope.is_allowed(dir.join("real.png")));
        let named = tauri::async_runtime::block_on(allow_media(app.handle().clone(), dir.join("rel.png").to_string_lossy().into()));
        assert_eq!(named.as_deref(), Ok(dir.join("real.png").to_str().unwrap()));
        assert!(scope.is_allowed(dir.join("real.png")));
        assert!(tauri::async_runtime::block_on(allow_media(app.handle().clone(), dir.join("notes.txt").to_string_lossy().into())).is_err());
        assert!(!scope.is_allowed(dir.join("notes.txt")));
    }

    #[test]
    fn setup_keeps_the_state_folder_out_of_the_asset_scope() {
        let app = tauri::test::mock_app();
        keep_state_out_of_assets(app.handle()).unwrap();
        let scope = tauri::Manager::asset_protocol_scope(app.handle());
        scope.allow_file(state_dir().join("bridge.json")).unwrap();
        scope.allow_directory(state_dir(), true).unwrap();
        assert!(!scope.is_allowed(state_dir().join("bridge.json")));
        assert!(!scope.is_allowed(state_dir().join("update-status.json")));
    }

    #[test]
    fn the_main_frame_goes_back_to_the_app_from_anywhere_else() {
        let go = |u: &str, dev: bool| {
            let mut to = None;
            keep_main_frame_on_app(&tauri::Url::parse(u).unwrap(), dev, |h| to = Some(h.to_string()));
            to
        };
        assert_eq!(go("tauri://localhost/", false), None);
        assert_eq!(go("http://localhost:1420/", true), None);
        assert_eq!(go("http://127.0.0.1:8080/", false).as_deref(), Some("tauri://localhost/"));
        assert_eq!(go("tauri://localhostevil/", false).as_deref(), Some("tauri://localhost/"));
        assert_eq!(go("http://localhost:1420/", false).as_deref(), Some("tauri://localhost/"));
        assert_eq!(go("http://127.0.0.1:8080/", true).as_deref(), Some("http://localhost:1420/"));
    }

    #[test]
    fn the_main_frame_shows_only_the_app_and_goes_back_to_it() {
        let doc = |u: &str, dev: bool| is_app_document(&tauri::Url::parse(u).unwrap(), dev);
        assert!(doc("tauri://localhost/", false));
        assert!(doc("http://localhost:1420/", true));
        for u in [
            "http://127.0.0.1:8080/",
            "http://localhost:1420/",
            "about:blank",
            "asset://localhost/%2Fa.pdf",
            "margin-pdf://localhost/%2Fa.pdf",
            "tauri://localhostevil/",
            "tauri://localhost.evil/",
            "tauri://evil/",
        ] {
            assert!(!doc(u, false), "{u}");
        }
        assert!(!doc("http://localhost:14200/", true));
        assert!(!doc("http://127.0.0.1:1420/", true));
        assert!(!doc("http://localhost:8080/", true));
        assert_eq!(app_home(false).as_str(), "tauri://localhost/");
        assert_eq!(app_home(true).as_str(), "http://localhost:1420/");
    }

    #[test]
    fn the_guard_reports_a_refused_navigation_and_nothing_else() {
        let mut seen = Vec::new();
        assert!(!guard_navigation(&tauri::Url::parse("https://example.com/a").unwrap(), false, |n| seen.push(n)));
        assert!(guard_navigation(&tauri::Url::parse("http://127.0.0.1:8080/").unwrap(), false, |n| seen.push(n)));
        assert!(guard_navigation(&tauri::Url::parse("tauri://localhost/").unwrap(), false, |n| seen.push(n)));
        assert_eq!(seen, vec!["https://example.com/a".to_string()]);
    }

    #[test]
    fn frames_may_go_only_to_the_app_or_an_allowed_web_pane_address() {
        let ok = |u: &str| may_navigate(&tauri::Url::parse(u).unwrap(), false);
        assert!(ok("tauri://localhost/"));
        assert!(ok("http://127.0.0.1:8080/"));
        assert!(ok("http://localhost:3000/a?b#c"));
        assert!(!ok("https://[::1]:8443/"));
        // WebKit hands the guard a parsed URL, so another spelling of 127.0.0.1 arrives as 127.0.0.1.
        assert!(ok("http://0x7f.1:8080/"));
        assert!(!ok("http://127.0.0.2:8080/"));
        assert!(!ok("http://127.0.0.1@example.com/"));
        assert!(!ok("http://user@localhost:8080/"));
        assert!(!ok("http://localhost.example.com/"));
        assert!(!ok("https://example.com/"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("data:text/html,hi"));
        assert!(!ok("blob:http://localhost:8080/x"));
        assert!(!ok("ws://localhost:8080/"));
    }

    #[test]
    fn a_blocked_notice_is_cut_to_its_cap() {
        let long = format!("https://example.com/{}", "a".repeat(1000));
        assert_eq!(blocked_notice(&tauri::Url::parse(&long).unwrap()).len(), super::BLOCKED_URL_CHARS);
    }

    #[test]
    fn a_batch_is_sent_while_changes_keep_coming() {
        use std::{sync::mpsc, time::{Duration, Instant}};
        let (tx, rx) = mpsc::channel::<String>();
        let writer = std::thread::spawn(move || {
            let start = Instant::now();
            // Never quiet for 200 ms; stops by itself after 5 s, or once the receiver is gone.
            while start.elapsed() < Duration::from_secs(5) && tx.send("/r/busy.log".into()).is_ok() {
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let start = Instant::now();
        let batch = super::next_batch(&rx, Duration::from_millis(200), Duration::from_millis(400));
        assert_eq!(batch, Some(vec!["/r/busy.log".to_string()]));
        assert!(start.elapsed() < Duration::from_secs(3), "sent before the changes stopped");
        drop(rx);
        writer.join().unwrap();
    }

    #[test]
    fn is_noise_keeps_ref_moves_and_drops_git_internals_and_build_output() {
        assert!(!is_noise("/r/src/main.rs"));
        assert!(!is_noise("/r/.git/HEAD"));
        assert!(!is_noise("/r/.git/refs/heads/main"));
        assert!(!is_noise("/r/.git/FETCH_HEAD"));
        assert!(!is_noise("/r/.git/config"));
        assert!(is_noise("/r/.git/config.lock"));
        assert!(is_noise("/r/.git/refs/heads/main.lock"));
        assert!(is_noise("/r/.git/index"));
        assert!(is_noise("/r/.git/objects/ab/cdef"));
        assert!(is_noise("/r/node_modules/x/y.js"));
        assert!(is_noise("/r/target/debug/a"));
    }
}
