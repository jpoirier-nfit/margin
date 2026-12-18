mod bridge;
mod fetch_error;
mod file_ops;
mod fs_ops;
mod git_auth;
mod git_ops;
mod hidden;
mod notes_ops;
mod release_sys;
mod release_update;
mod search_ops;
mod web_pane;

use file_ops::{Conflict, OpRecord};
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
use tauri::{AppHandle, Emitter, State};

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

/// The home folder, canonical; empty when `HOME` is unset or does not resolve.
#[tauri::command]
async fn home_dir() -> String {
    canonical_home(std::env::var_os("HOME"))
}

fn canonical_home(home: Option<std::ffi::OsString>) -> String {
    home.and_then(|h| std::fs::canonicalize(h).ok())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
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

fn state_dir() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_default();
    Path::new(&home).join("Library/Application Support/Margin")
}

/// The updater's status file (see scripts/status.sh), or null when no update has run.
#[tauri::command]
async fn update_status() -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(state_dir().join("update-status.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

/// The local updater's script in the checkout this build was made from.
fn agent_script() -> std::path::PathBuf {
    let repo = option_env!("MARGIN_SRC_DIR").unwrap_or(env!("CARGO_MANIFEST_DIR"));
    Path::new(repo).join("../scripts/agent.sh")
}

/// Whether this build was made from a checkout that is still there, so it follows that checkout's `main`.
fn has_local_updater() -> bool {
    agent_script().is_file()
}

/// "local" when `script` (the local updater) exists, "release" when this build updates from GitHub releases.
fn mode_for(script: &Path) -> &'static str {
    if script.is_file() { "local" } else { "release" }
}

#[tauri::command]
fn update_mode() -> &'static str {
    mode_for(&agent_script())
}

/// Asks the updater to compare `main` with the installed build and update if they differ.
#[tauri::command]
async fn check_for_update() -> Result<(), String> {
    start_update_check(&agent_script())
}

fn running_version() -> Result<release_update::Version, String> {
    release_update::Version::parse(env!("CARGO_PKG_VERSION")).ok_or_else(|| "This build has no X.Y.Z version.".to_string())
}

/// This process's release installs: one at a time, none after one finished.
static RELEASE: release_update::Session = release_update::Session::new();

/// Compares the latest published GitHub release with this build, or reports an install waiting for a restart.
#[tauri::command]
async fn check_release() -> Result<release_update::Check, String> {
    blocking(|| release_update::check(&RELEASE, &release_sys::Http::new(), running_version()?)).await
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
        let net = release_sys::Http::new();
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

fn cache_dir() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_default();
    Path::new(&home).join("Library/Caches/Margin")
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
fn start_update_check(script: &Path) -> Result<(), String> {
    if !script.is_file() {
        return Err("This copy of Margin was not built from a local checkout, so it cannot update itself. \
                    Get new versions from the Releases page."
            .to_string());
    }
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

/// Where the window or a frame in it may navigate: the app itself, the asset protocol (the PDF frame), blank frames and
/// an address a web pane may show (`web_pane::check_url`). Anything else, such as a link clicked in rendered Markdown or
/// a web pane's redirect to another host, is refused.
fn may_navigate(url: &tauri::Url, dev: bool) -> bool {
    is_app_url(url, dev) || web_pane::check_url(url.as_str()).is_ok()
}

/// The longest address a `web-pane-blocked` event carries.
const BLOCKED_URL_CHARS: usize = 300;

/// Runs a refused navigation past the UI, which shows it in the web panes on screen.
fn blocked_notice(url: &tauri::Url) -> String {
    url.as_str().chars().take(BLOCKED_URL_CHARS).collect()
}

/// Whether a server is listening at an address a web pane may show; refused for any other address.
#[tauri::command]
async fn web_pane_probe(url: String) -> Result<bool, String> {
    blocking(move || web_pane::probe(&url)).await
}

fn is_app_url(url: &tauri::Url, dev: bool) -> bool {
    let host = url.host_str();
    match url.scheme() {
        "tauri" | "asset" | "ipc" => host == Some("localhost"),
        "about" => true,
        "http" | "https" => {
            matches!(host, Some("tauri.localhost" | "asset.localhost" | "ipc.localhost"))
                || (dev && host == Some("localhost") && url.port() == Some(1420))
        }
        _ => false,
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

/// Watches `root` and emits `fs-changed` with the changed paths, batched over 300 ms. The root is
/// recorded as open (see `register_root`).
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
        while let Ok(first) = rx.recv() {
            let mut paths = vec![first];
            while let Ok(p) = rx.recv_timeout(Duration::from_millis(300)) {
                paths.push(p);
            }
            paths.sort();
            paths.dedup();
            paths.truncate(500);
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
                    let ok = may_navigate(url, tauri::is_dev());
                    if !ok {
                        let _ = webview.emit("web-pane-blocked", blocked_notice(url));
                    }
                    ok
                })
                .build(),
        )
        .manage(WatchState::default())
        .setup(|app| {
            bridge::init(app.handle());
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
            search_names,
            search_contents,
            web_pane_probe,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{FileOpsFlags, blocked_notice, is_app_url, is_noise, may_navigate, mode_for, start_update_check};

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
    fn home_dir_is_the_canonical_home_folder() {
        let want = std::fs::canonicalize(std::env::var_os("HOME").expect("HOME is set in tests")).unwrap();
        assert_eq!(tauri::async_runtime::block_on(super::home_dir()), want.to_string_lossy());
    }

    #[test]
    fn home_dir_resolves_a_home_given_through_a_symlink_and_is_empty_without_one() {
        // macOS's temp dir sits under /var, a symlink to /private/var.
        let dir = std::env::temp_dir();
        let canon = std::fs::canonicalize(&dir).unwrap();
        assert_ne!(dir, canon, "the temp dir path goes through a symlink");
        assert_eq!(super::canonical_home(Some(dir.into_os_string())), canon.to_string_lossy());
        assert_eq!(super::canonical_home(None), "");
        assert_eq!(super::canonical_home(Some("/no/such/home-folder".into())), "");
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
        let err = start_update_check(std::path::Path::new("/nonexistent/scripts/agent.sh")).unwrap_err();
        assert!(err.contains("cannot update itself"), "{err}");
    }

    #[test]
    fn a_build_with_its_checkout_follows_main_and_one_without_updates_from_releases() {
        let t = tempfile::tempdir().unwrap();
        let script = t.path().join("scripts/agent.sh");
        assert_eq!(mode_for(&script), "release");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::create_dir(&script).unwrap();
        assert_eq!(mode_for(&script), "release", "a folder is not the script");
        std::fs::remove_dir(&script).unwrap();
        std::fs::write(&script, "").unwrap();
        assert_eq!(mode_for(&script), "local");
    }

    #[test]
    fn navigation_stays_inside_the_app() {
        let ok = |u: &str, dev: bool| is_app_url(&tauri::Url::parse(u).unwrap(), dev);
        assert!(ok("tauri://localhost/", false));
        assert!(ok("tauri://localhost/index.html", false));
        assert!(ok("asset://localhost/%2FUsers%2Fme%2Fa.pdf", false));
        assert!(ok("http://asset.localhost/%2Fa.pdf", false));
        assert!(ok("about:blank", false));
        assert!(ok("http://localhost:1420/", true));
        assert!(!ok("http://localhost:1420/", false));
        assert!(!ok("http://localhost:3000/", true));
        assert!(!ok("https://example.com/", false));
        assert!(!ok("https://localhost.example.com/", false));
        assert!(!ok("file:///etc/passwd", false));
        assert!(!ok("tauri://evil.example/", false));
    }

    #[test]
    fn frames_may_go_only_to_the_app_or_an_allowed_web_pane_address() {
        let ok = |u: &str| may_navigate(&tauri::Url::parse(u).unwrap(), false);
        assert!(ok("tauri://localhost/"));
        assert!(ok("http://127.0.0.1:8080/"));
        assert!(ok("http://localhost:3000/a?b#c"));
        assert!(ok("https://[::1]:8443/"));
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
