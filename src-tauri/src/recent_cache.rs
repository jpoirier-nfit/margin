//! What the bridge's lists need from a folder walk, kept for a few seconds so an AI calling
//! `margin_get_state` over and over does not walk the whole tree each time.
//!
//! A request never walks. It reads the last finished walk of its folder; when that is older than
//! `ttl` it still gets it at once, marked stale, while one background walk replaces it. A folder
//! with no finished walk waits up to `cold_wait` for the first one, then gets the walk's partial
//! result so far, marked stale. A walk stops at `max_files` files or `max_walk` and marks its
//! result truncated. Nothing runs when no request arrives.

use crate::{fs_ops::{self, Entry}, git_ops, hidden::Matcher, notes_ops::is_note_path};
use std::{
    collections::HashMap,
    ops::ControlFlow,
    path::Path,
    sync::{
        Arc, Condvar, Mutex, MutexGuard, OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

/// Files in `margin_get_state`'s `recent_changed`.
pub const RECENT_KEEP: usize = 10;
/// Notes `margin_list_notes` returns at most.
pub const NOTES_KEEP: usize = 200;
/// Folders kept at once: the open folder and a few `margin_list_notes` subfolders.
const MAX_FOLDERS: usize = 8;

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// A finished walk younger than this is served as fresh.
    pub ttl: Duration,
    /// How long a request for a folder with no finished walk waits for one.
    pub cold_wait: Duration,
    /// A walk stops after listing this many files.
    pub max_files: usize,
    /// A walk stops after this long.
    pub max_walk: Duration,
    /// A running walk shares its partial result every this many files.
    pub publish_every: usize,
}

pub const LIMITS: Limits = Limits {
    ttl: Duration::from_secs(5),
    cold_wait: Duration::from_secs(1),
    max_files: 2_000_000,
    max_walk: Duration::from_secs(30),
    publish_every: 4096,
};

/// One walk's result: the newest files and the newest notes, each newest first.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Listing {
    pub recent: Vec<Entry>,
    pub notes: Vec<Entry>,
    /// Notes the walk saw, `notes` holds the newest `NOTES_KEEP` of them.
    pub notes_total: usize,
    /// The walk stopped at a budget, so files may be missing.
    pub truncated: bool,
}

/// A listing as served: `stale` when it is older than the TTL or from a walk still running.
#[derive(Clone, Debug)]
pub struct Served {
    pub listing: Arc<Listing>,
    pub stale: bool,
    pub age: Duration,
}

/// The newest `keep` entries pushed, ties in push order, the same as a stable sort of all of them.
struct Newest {
    keep: usize,
    buf: Vec<Entry>,
}

impl Newest {
    fn new(keep: usize) -> Self {
        Newest { keep, buf: Vec::new() }
    }
    fn push(&mut self, e: Entry) {
        self.buf.push(e);
        if self.buf.len() >= 2 * self.keep.max(64) {
            self.trim();
        }
    }
    fn trim(&mut self) {
        self.buf.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
        self.buf.truncate(self.keep);
    }
    fn sorted(&mut self) -> Vec<Entry> {
        self.trim();
        self.buf.clone()
    }
}

/// Walks `base` the way `fs_ops::recent_files(base, 0, true, 0.0, hide, false)` does, keeping only
/// the newest files and notes. `publish` gets the result so far every `publish_every` files.
pub fn walk(base: &str, hide: &Matcher, limits: &Limits, cancel: &AtomicBool, mut publish: impl FnMut(Listing)) -> Result<Listing, String> {
    let started = Instant::now();
    let (mut recent, mut notes) = (Newest::new(RECENT_KEEP), Newest::new(NOTES_KEEP));
    let (mut files, mut notes_total, mut truncated) = (0usize, 0usize, false);
    fs_ops::walk_files(base, true, 0.0, hide, false, |e| {
        files += 1;
        if is_note_path(Path::new(&e.path)) {
            notes_total += 1;
            notes.push(e.clone());
        }
        recent.push(e);
        if cancel.load(Ordering::Relaxed) {
            return ControlFlow::Break(());
        }
        if files >= limits.max_files || started.elapsed() >= limits.max_walk {
            truncated = true;
            return ControlFlow::Break(());
        }
        if files.is_multiple_of(limits.publish_every) {
            publish(Listing { recent: recent.sorted(), notes: notes.sorted(), notes_total, truncated: true });
        }
        ControlFlow::Continue(())
    })?;
    Ok(Listing { recent: recent.sorted(), notes: notes.sorted(), notes_total, truncated })
}

struct Folder {
    hide: Arc<Matcher>,
    done: Option<(Arc<Listing>, Instant)>,
    partial: Option<Arc<Listing>>,
    /// The running walk's cancel flag; `None` when no walk runs.
    walking: Option<Arc<AtomicBool>>,
}

impl Folder {
    fn new(hide: Arc<Matcher>) -> Self {
        Folder { hide, done: None, partial: None, walking: None }
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        if let Some(cancel) = &self.walking {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

struct Branch {
    name: Option<String>,
    at: Instant,
    checking: bool,
}

pub struct Cache {
    limits: Limits,
    folders: Mutex<HashMap<String, Folder>>,
    finished: Condvar,
    branches: Arc<Mutex<HashMap<String, Branch>>>,
    /// Walks started, for tests.
    walks: AtomicUsize,
}

/// The cache the bridge uses.
pub fn shared() -> &'static Arc<Cache> {
    static CACHE: OnceLock<Arc<Cache>> = OnceLock::new();
    CACHE.get_or_init(|| Cache::new(LIMITS))
}

impl Cache {
    pub fn new(limits: Limits) -> Arc<Self> {
        Arc::new(Cache {
            limits,
            folders: Mutex::default(),
            finished: Condvar::new(),
            branches: Arc::default(),
            walks: AtomicUsize::new(0),
        })
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Folder>> {
        self.folders.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The listing of the folder `base`, keyed by its path, so another open folder never reads it.
    /// A listing made with other hide rules is dropped and its walk stopped. Past `MAX_FOLDERS`, the
    /// least recently walked folder with no walk running is dropped.
    pub fn get(self: &Arc<Self>, base: &str, hide: Arc<Matcher>) -> Result<Served, String> {
        if !Path::new(base).is_dir() {
            return Err(format!("{base}: not a directory"));
        }
        let mut folders = self.lock();
        if !folders.contains_key(base) && folders.len() >= MAX_FOLDERS {
            let idle = folders.iter().filter(|(_, f)| f.walking.is_none());
            if let Some(oldest) = idle.min_by_key(|(_, f)| f.done.as_ref().map(|d| d.1)).map(|(k, _)| k.clone()) {
                folders.remove(&oldest);
            }
        }
        let folder = folders.entry(base.to_string()).or_insert_with(|| Folder::new(hide.clone()));
        if !Arc::ptr_eq(&folder.hide, &hide) {
            *folder = Folder::new(hide.clone());
        }
        if let Some((listing, at)) = &folder.done
            && at.elapsed() < self.limits.ttl
        {
            return Ok(Served { listing: listing.clone(), stale: false, age: at.elapsed() });
        }
        if folder.walking.is_none() {
            let cancel = Arc::new(AtomicBool::new(false));
            folder.walking = Some(cancel.clone());
            self.walks.fetch_add(1, Ordering::Relaxed);
            let (cache, base) = (self.clone(), base.to_string());
            std::thread::spawn(move || cache.refresh(&base, &hide, &cancel));
        }
        if let Some((listing, at)) = &folder.done {
            return Ok(Served { listing: listing.clone(), stale: true, age: at.elapsed() });
        }
        let deadline = Instant::now() + self.limits.cold_wait;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            folders = self.finished.wait_timeout(folders, left).unwrap_or_else(|e| e.into_inner()).0;
            let Some(folder) = folders.get(base) else {
                return Ok(Served { listing: Arc::default(), stale: true, age: Duration::ZERO });
            };
            if let Some((listing, at)) = &folder.done {
                return Ok(Served { listing: listing.clone(), stale: false, age: at.elapsed() });
            }
            if Instant::now() >= deadline {
                let listing = folder.partial.clone().unwrap_or_default();
                return Ok(Served { listing, stale: true, age: Duration::ZERO });
            }
        }
    }

    /// Runs one walk and stores it, unless the folder was dropped or replaced meanwhile.
    fn refresh(&self, base: &str, hide: &Matcher, cancel: &Arc<AtomicBool>) {
        let current = |f: &Folder| f.walking.as_ref().is_some_and(|c| Arc::ptr_eq(c, cancel));
        let result = walk(base, hide, &self.limits, cancel, |partial| {
            if let Some(f) = self.lock().get_mut(base).filter(|f| current(f)) {
                f.partial = Some(Arc::new(partial));
            }
        });
        let mut folders = self.lock();
        let is_current = folders.get(base).is_some_and(current);
        match result {
            Ok(listing) if is_current => {
                if let Some(f) = folders.get_mut(base) {
                    f.walking = None;
                    f.partial = None;
                    f.done = Some((Arc::new(listing), Instant::now()));
                }
            }
            // The folder went away during the walk: forget it.
            Err(_) if is_current => drop(folders.remove(base)),
            _ => {}
        }
        self.finished.notify_all();
    }

    /// The branch `git rev-parse --abbrev-ref HEAD` names in `repo`. The first ask runs git; after
    /// the TTL the last answer is returned while one background check replaces it.
    pub fn branch(&self, repo: &str) -> Option<String> {
        let store = |branches: &Mutex<HashMap<String, Branch>>, repo: &str, name: Option<String>| {
            let mut b = branches.lock().unwrap_or_else(|e| e.into_inner());
            if !b.contains_key(repo) && b.len() >= MAX_FOLDERS {
                b.clear();
            }
            b.insert(repo.to_string(), Branch { name, at: Instant::now(), checking: false });
        };
        {
            let mut branches = self.branches.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(b) = branches.get_mut(repo) {
                if b.at.elapsed() >= self.limits.ttl && !b.checking {
                    b.checking = true;
                    let (branches, repo) = (self.branches.clone(), repo.to_string());
                    std::thread::spawn(move || store(&branches, &repo, git_ops::current_branch(&repo)));
                }
                return b.name.clone();
            }
        }
        let name = git_ops::current_branch(repo);
        store(&self.branches, repo, name.clone());
        name
    }

    #[cfg(test)]
    pub fn walks(&self) -> usize {
        self.walks.load(Ordering::Relaxed)
    }

    #[cfg(test)]
    fn folder_count(&self) -> usize {
        self.lock().len()
    }

    #[cfg(test)]
    fn walking(&self) -> usize {
        self.lock().values().filter(|f| f.walking.is_some()).count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{hidden::Spec, perf_tree};
    use std::fs;
    use tempfile::tempdir;

    fn limits(ttl_ms: u64, cold_wait_ms: u64) -> Limits {
        Limits { ttl: Duration::from_millis(ttl_ms), cold_wait: Duration::from_millis(cold_wait_ms), ..LIMITS }
    }

    fn defaults() -> Arc<Matcher> {
        Arc::new(Matcher::from_spec(&Spec::defaults()))
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    /// Calls `get` until the answer is fresh, for at most 60 s.
    fn fresh(cache: &Arc<Cache>, base: &str, hide: &Arc<Matcher>) -> Served {
        let started = Instant::now();
        loop {
            let served = cache.get(base, hide.clone()).unwrap();
            if !served.stale || started.elapsed() > Duration::from_secs(60) {
                return served;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn names(list: &[Entry]) -> Vec<&str> {
        list.iter().map(|e| e.name.as_str()).collect()
    }

    fn small_root() -> (tempfile::TempDir, String) {
        let d = tempdir().unwrap();
        let root = s(&fs::canonicalize(d.path()).unwrap());
        fs::write(Path::new(&root).join("first.md"), "1").unwrap();
        (d, root)
    }

    #[test]
    fn a_fresh_listing_equals_a_direct_walk_on_the_large_tree() {
        let root = s(perf_tree::large().root());
        let hide = defaults();
        let served = fresh(&Cache::new(LIMITS), &root, &hide);
        assert!(!served.stale && !served.listing.truncated);
        let all = fs_ops::recent_files(&root, 0, true, 0.0, &hide, false).unwrap().files;
        let notes: Vec<Entry> = all.iter().filter(|e| is_note_path(Path::new(&e.path))).cloned().collect();
        assert_eq!(served.listing.recent, all[..RECENT_KEEP]);
        assert_eq!(served.listing.notes, notes[..NOTES_KEEP]);
        assert_eq!(served.listing.notes_total, perf_tree::large().notes);
    }

    #[test]
    fn newest_keeps_the_same_entries_and_tie_order_as_a_stable_sort() {
        let entry = |name: &str, mtime: f64| Entry { name: name.into(), path: name.into(), is_dir: false, size: 0, mtime, git: None, hidden: false };
        let all: Vec<Entry> = (0..1000).map(|i| entry(&format!("f{i}"), f64::from(i % 7))).collect();
        let mut newest = Newest::new(10);
        all.iter().cloned().for_each(|e| newest.push(e));
        let mut want = all.clone();
        want.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
        assert_eq!(newest.sorted(), want[..10]);
    }

    #[test]
    fn an_answer_is_fresh_inside_the_ttl_then_stale_while_one_walk_replaces_it() {
        let (_d, root) = small_root();
        let hide = defaults();
        let cache = Cache::new(limits(200, 1000));
        let first = cache.get(&root, hide.clone()).unwrap();
        assert!(!first.stale);
        assert_eq!(names(&first.listing.notes), ["first.md"]);
        fs::write(Path::new(&root).join("second.md"), "2").unwrap();
        let cached = cache.get(&root, hide.clone()).unwrap();
        assert!(!cached.stale);
        assert_eq!(names(&cached.listing.notes), ["first.md"], "served from the cache inside the TTL");
        assert_eq!(cache.walks(), 1);
        std::thread::sleep(Duration::from_millis(250));
        let expired = cache.get(&root, hide.clone()).unwrap();
        assert!(expired.stale && expired.age >= Duration::from_millis(200), "{expired:?}");
        assert_eq!(names(&expired.listing.notes), ["first.md"], "the old answer at once");
        let renewed = fresh(&cache, &root, &hide);
        assert_eq!(names(&renewed.listing.notes), ["second.md", "first.md"]);
        assert_eq!(cache.walks(), 2);
    }

    #[test]
    fn concurrent_requests_start_one_walk() {
        let root = s(perf_tree::large().root());
        let hide = defaults();
        let cache = Cache::new(limits(60_000, 0));
        std::thread::scope(|sc| {
            for _ in 0..8 {
                sc.spawn(|| cache.get(&root, hide.clone()).unwrap());
            }
        });
        fresh(&cache, &root, &hide);
        assert_eq!(cache.walks(), 1);
    }

    #[test]
    fn a_cold_request_returns_within_its_wait_marked_stale_then_the_walk_completes() {
        let root = s(perf_tree::large().root());
        let hide = defaults();
        let cache = Cache::new(Limits { publish_every: 256, ..limits(60_000, 20) });
        let started = Instant::now();
        let cold = cache.get(&root, hide.clone()).unwrap();
        let took = started.elapsed();
        assert!(took < Duration::from_millis(20 + 200), "blocked {took:?}");
        assert!(cold.stale, "a 29,220-file walk does not finish in 20 ms");
        assert!(cold.listing.recent.len() <= RECENT_KEEP);
        let done = fresh(&cache, &root, &hide);
        assert!(!done.stale && !done.listing.truncated);
        assert_eq!(done.listing.recent, fs_ops::recent_files(&root, RECENT_KEEP, true, 0.0, &hide, false).unwrap().files);
    }

    #[test]
    fn a_running_walk_shares_partial_results_marked_truncated() {
        let root = s(perf_tree::large().root());
        let mut partials = vec![];
        let budget = Limits { publish_every: 1000, ..LIMITS };
        let full = walk(&root, &defaults(), &budget, &AtomicBool::new(false), |p| partials.push(p)).unwrap();
        assert_eq!(partials.len(), perf_tree::large().visible_files / 1000);
        assert!(partials.iter().all(|p| p.truncated && p.recent.len() == RECENT_KEEP));
        assert!(partials.windows(2).all(|w| w[0].notes_total <= w[1].notes_total));
        assert!(!full.truncated);
    }

    #[test]
    fn a_walk_stops_at_its_file_or_time_budget_and_says_so() {
        let root = s(perf_tree::large().root());
        let never = AtomicBool::new(false);
        let by_files = walk(&root, &defaults(), &Limits { max_files: 100, ..LIMITS }, &never, |_| {}).unwrap();
        assert!(by_files.truncated);
        assert_eq!(by_files.recent.len(), RECENT_KEEP);
        assert!(by_files.notes_total < perf_tree::large().notes);
        let by_time = walk(&root, &defaults(), &Limits { max_walk: Duration::ZERO, ..LIMITS }, &never, |_| {}).unwrap();
        assert!(by_time.truncated);
        assert_eq!(by_time.recent.len(), 1, "the first file, then the clock stops it");
    }

    #[test]
    fn new_hide_rules_drop_the_cached_listing() {
        let (_d, root) = small_root();
        fs::write(Path::new(&root).join(".DS_Store"), "junk").unwrap();
        let cache = Cache::new(limits(60_000, 1000));
        let hidden = fresh(&cache, &root, &defaults());
        assert_eq!(names(&hidden.listing.recent), ["first.md"]);
        let shown = fresh(&cache, &root, &Arc::new(Matcher::none()));
        assert_eq!(shown.listing.recent.len(), 2, "{:?}", names(&shown.listing.recent));
        assert_eq!(cache.walks(), 2);
    }

    #[test]
    fn each_folder_is_answered_from_its_own_walk() {
        let (_a, a) = small_root();
        let (_b, b) = small_root();
        fs::write(Path::new(&b).join("only-b.md"), "b").unwrap();
        let cache = Cache::new(limits(60_000, 1000));
        let hide = defaults();
        assert!(fresh(&cache, &a, &hide).listing.recent.iter().all(|e| e.path.starts_with(&a)));
        let other = fresh(&cache, &b, &hide);
        assert!(other.listing.recent.iter().all(|e| e.path.starts_with(&b)));
        assert_eq!(names(&other.listing.notes), ["only-b.md", "first.md"]);
    }

    #[test]
    fn nothing_runs_between_requests_and_the_folder_count_stays_bounded() {
        let cache = Cache::new(limits(60_000, 1000));
        let hide = defaults();
        let dirs: Vec<_> = (0..MAX_FOLDERS + 4).map(|_| small_root()).collect();
        for (_, root) in &dirs {
            fresh(&cache, root, &hide);
        }
        assert_eq!(cache.folder_count(), MAX_FOLDERS);
        let walks = cache.walks();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!((cache.walks(), cache.walking()), (walks, 0), "no walk without a request");
    }

    #[test]
    fn a_missing_folder_is_an_error() {
        let cache = Cache::new(LIMITS);
        assert!(cache.get("/nonexistent/margin-test", defaults()).is_err());
    }

    #[test]
    fn the_branch_is_cached_for_the_ttl() {
        let (_d, root) = small_root();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .arg("-C")
                .arg(&root)
                .args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_AUTHOR_NAME", "t")
                .env("GIT_AUTHOR_EMAIL", "t@example.com")
                .env("GIT_COMMITTER_NAME", "t")
                .env("GIT_COMMITTER_EMAIL", "t@example.com")
                .output()
                .unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q", "-b", "main"]);
        git(&["commit", "-q", "--allow-empty", "-m", "init"]);
        let ttl = Duration::from_secs(2);
        let cache = Cache::new(Limits { ttl, ..LIMITS });
        assert_eq!(cache.branch(&root).as_deref(), Some("main"));
        let asked = Instant::now();
        git(&["checkout", "-q", "-b", "other"]);
        assert!(asked.elapsed() < ttl, "the checkout took the whole TTL");
        assert_eq!(cache.branch(&root).as_deref(), Some("main"), "inside the TTL");
        std::thread::sleep((ttl + Duration::from_millis(50)).saturating_sub(asked.elapsed()));
        assert_eq!(cache.branch(&root).as_deref(), Some("main"), "the last answer while git runs again");
        let started = Instant::now();
        while cache.branch(&root).as_deref() != Some("other") && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(cache.branch(&root).as_deref(), Some("other"));
    }
}
