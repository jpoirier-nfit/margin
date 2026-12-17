mod bridge;
mod fs_ops;
mod git_ops;
mod notes_ops;
mod search_ops;

use fs_ops::{Entry, TextFile};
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

#[tauri::command]
async fn stat_path(path: String) -> Result<Entry, String> {
    fs_ops::stat(&path)
}

#[tauri::command]
async fn list_dir(path: String, respect_ignore: bool) -> Result<Vec<Entry>, String> {
    blocking(move || fs_ops::list_dir(&path, respect_ignore)).await
}

#[tauri::command]
async fn recent_files(
    root: String,
    limit: usize,
    respect_ignore: bool,
    since: Option<f64>,
) -> Result<Vec<Entry>, String> {
    blocking(move || fs_ops::recent_files(&root, limit, respect_ignore, since.unwrap_or(0.0))).await
}

#[tauri::command]
async fn git_status(root: String) -> HashMap<String, String> {
    blocking(move || Ok(fs_ops::git_status(&root))).await.unwrap_or_default()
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
    blocking(move || git_ops::compare(&root, &base, compare.as_deref(), since_fork)).await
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

#[tauri::command]
async fn git_fetch(root: String) -> Result<(), String> {
    blocking(move || git_ops::fetch(&root)).await
}

#[tauri::command]
async fn create_folder(root: String, parent: String, name: String) -> Result<String, String> {
    notes_ops::create_folder(&root, &parent, &name)
}

#[tauri::command]
async fn create_note(root: String, parent: String, name: String) -> Result<String, String> {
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
    notes_ops::save_note(&root, &path, &content, expected_mtime, force)
}

#[tauri::command]
async fn search_names(
    root: String,
    query: String,
    limit: usize,
    respect_ignore: bool,
) -> Result<Vec<NameHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_ops::search_names(&root, &query, limit, respect_ignore)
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
        search_ops::search_contents(&root, &query, regex, case_sensitive, limit, respect_ignore, &cancelled)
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

/// Asks the updater to compare `main` with the installed build and update if they differ.
#[tauri::command]
async fn check_for_update() -> Result<(), String> {
    let repo = option_env!("MARGIN_SRC_DIR").unwrap_or(env!("CARGO_MANIFEST_DIR"));
    let script = Path::new(repo).join("../scripts/agent.sh");
    std::process::Command::new("bash")
        .arg(script)
        .arg("check-now")
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("check-now: {e}"))
}

/// Paths whose changes are not worth a refresh. Branch and HEAD moves and fetches inside `.git` are kept.
fn is_noise(path: &str) -> bool {
    if path.contains("/.git/") {
        let keep = path.ends_with("/.git/HEAD")
            || path.ends_with("/.git/packed-refs")
            || path.ends_with("/.git/FETCH_HEAD")
            || path.contains("/.git/refs/");
        return !keep || path.ends_with(".lock");
    }
    ["/node_modules/", "/target/"].iter().any(|s| path.contains(s))
}

/// Watches `root` and emits `fs-changed` with the changed paths, batched over 300 ms.
#[tauri::command]
fn watch_root(app: AppHandle, state: State<WatchState>, root: String) -> Result<(), String> {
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
        .manage(WatchState::default())
        .setup(|app| {
            bridge::init(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            canonicalize_path,
            stat_path,
            list_dir,
            recent_files,
            git_status,
            read_text,
            read_hex,
            watch_root,
            create_folder,
            create_note,
            save_note,
            git_info,
            git_repo_root,
            git_repos_under,
            git_cancel_repo_scan,
            git_fingerprint,
            git_compare,
            git_file_diff,
            git_fetch,
            update_status,
            check_for_update,
            bridge::bridge_report_state,
            bridge::bridge_connect_command,
            search_names,
            search_contents,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::is_noise;

    #[test]
    fn is_noise_keeps_ref_moves_and_drops_git_internals_and_build_output() {
        assert!(!is_noise("/r/src/main.rs"));
        assert!(!is_noise("/r/.git/HEAD"));
        assert!(!is_noise("/r/.git/refs/heads/main"));
        assert!(!is_noise("/r/.git/FETCH_HEAD"));
        assert!(is_noise("/r/.git/refs/heads/main.lock"));
        assert!(is_noise("/r/.git/index"));
        assert!(is_noise("/r/.git/objects/ab/cdef"));
        assert!(is_noise("/r/node_modules/x/y.js"));
        assert!(is_noise("/r/target/debug/a"));
    }
}
