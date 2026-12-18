//! What the bridge's lists need from a folder walk, kept for a few seconds so an AI calling
//! `margin_get_state` over and over does not walk the whole tree each time.
//!
//! A request never walks on its own thread. It reads the last finished walk of its folder; when
//! that is `ttl` old or older, measured from the moment the walk started, it still gets it at once,
//! marked stale, while one background walk replaces it. A folder with no finished walk waits up to
//! `cold_wait` for the first one, then gets the walk's partial result so far, marked stale. A walk
//! stops after `max_entries` entries or `max_walk` and marks its result truncated. There is no
//! periodic walk: a walk starts only for a request, and may finish after that request returned.
//! Every limit is in `LIMITS`.

use crate::{fs_ops::{self, Entry}, git_ops, hidden::Matcher, notes_ops::is_note_path};
use std::{
    collections::HashMap,
    ops::ControlFlow,
    path::Path,
    sync::{
        Arc, Condvar, Mutex, MutexGuard, OnceLock, mpsc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// A listing whose walk started less than this long ago is fresh. Also the branch's TTL.
    pub ttl: Duration,
    /// How long a request for a folder with no finished walk waits for one.
    pub cold_wait: Duration,
    /// A walk stops after this many entries: files, folders, hidden files and unreadable ones.
    pub max_entries: usize,
    /// A walk stops after this long.
    pub max_walk: Duration,
    /// A walk still running `max_walk` plus this long after it started is abandoned: its result is
    /// never stored, and the next request may start another.
    pub watchdog_slack: Duration,
    /// A running walk shares its partial result every this many entries.
    pub publish_every: usize,
    /// Folders kept at once, and repositories whose branch is kept.
    pub max_folders: usize,
    /// Walks running at once.
    pub max_walks: usize,
    /// Files in `margin_get_state`'s `recent_changed`.
    pub recent_keep: usize,
    /// Notes `margin_list_notes` returns at most.
    pub notes_keep: usize,
    /// How long a request waits for `git` to name a branch.
    pub git_timeout: Duration,
}

pub const LIMITS: Limits = Limits {
    ttl: Duration::from_secs(5),
    cold_wait: Duration::from_secs(1),
    max_entries: 2_000_000,
    max_walk: Duration::from_secs(30),
    watchdog_slack: Duration::from_secs(10),
    publish_every: 4096,
    max_folders: 8,
    max_walks: 2,
    recent_keep: 10,
    notes_keep: 200,
    git_timeout: Duration::from_secs(10),
};

/// A moment, aged by the larger of the monotonic and the wall clock. macOS stops `Instant` while
/// the Mac sleeps; the wall clock does not, so a listing from before a sleep is not served as fresh
/// after it.
#[derive(Clone, Copy, Debug)]
struct Stamp {
    mono: Instant,
    wall: SystemTime,
}

impl Stamp {
    fn now() -> Self {
        Stamp { mono: Instant::now(), wall: SystemTime::now() }
    }
    fn age(&self) -> Duration {
        self.mono.elapsed().max(self.wall.elapsed().unwrap_or_default())
    }
}

/// One walk's result: the newest files and the newest notes, each newest first.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Listing {
    pub recent: Vec<Entry>,
    pub notes: Vec<Entry>,
    /// Notes the walk saw, `notes` holds the newest `notes_keep` of them.
    pub notes_total: usize,
    /// The walk stopped early (a budget, or it was cancelled) or is still running, so files may be missing.
    pub truncated: bool,
}

/// A listing as served. `stale` when its walk started `ttl` ago or more, or it is a partial or empty
/// answer; `age` is the time since its walk started.
#[derive(Clone, Debug)]
pub struct Served {
    pub listing: Arc<Listing>,
    pub stale: bool,
    pub age: Duration,
}

impl Served {
    /// No listing yet: an empty answer, stale and truncated.
    fn empty() -> Self {
        Served { listing: Arc::new(Listing { truncated: true, ..Listing::default() }), stale: true, age: Duration::ZERO }
    }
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

/// The walk a cache runs: `walk` in the app, a stand-in in tests.
pub type Walker = dyn Fn(&str, &Matcher, &Limits, &AtomicBool, &mut dyn FnMut(Listing)) -> Result<Listing, String> + Send + Sync;

/// Walks `base` the way `fs_ops::recent_files(base, 0, true, 0.0, hide, false)` does, keeping only
/// the newest files and notes. Every entry the walk meets counts against `max_entries` and checks
/// the clock and `cancel`; a walk that stops early returns `truncated: true`. `publish` gets the
/// result so far every `publish_every` entries.
pub fn walk(base: &str, hide: &Matcher, limits: &Limits, cancel: &AtomicBool, publish: &mut dyn FnMut(Listing)) -> Result<Listing, String> {
    let started = Instant::now();
    let (mut recent, mut notes) = (Newest::new(limits.recent_keep), Newest::new(limits.notes_keep));
    let (mut entries, mut notes_total, mut truncated) = (0usize, 0usize, false);
    fs_ops::walk_files(base, true, 0.0, hide, false, |item| {
        entries += 1;
        if let Some(e) = item {
            if is_note_path(Path::new(&e.path)) {
                notes_total += 1;
                notes.push(e.clone());
            }
            recent.push(e);
        }
        if cancel.load(Ordering::Relaxed) || entries >= limits.max_entries || started.elapsed() >= limits.max_walk {
            truncated = true;
            return ControlFlow::Break(());
        }
        if entries.is_multiple_of(limits.publish_every) {
            publish(Listing { recent: recent.sorted(), notes: notes.sorted(), notes_total, truncated: true });
        }
        ControlFlow::Continue(())
    })?;
    Ok(Listing { recent: recent.sorted(), notes: notes.sorted(), notes_total, truncated })
}

/// A running walk: its cancel flag, which also tells its generation apart, and its start.
struct Running {
    cancel: Arc<AtomicBool>,
    started: Instant,
}

struct Folder {
    /// Hide rules are told apart by `Arc` identity: `hidden::set_current` makes a new `Arc` for
    /// every change and `hidden::current` hands out the same one until then.
    hide: Arc<Matcher>,
    done: Option<(Arc<Listing>, Stamp)>,
    partial: Option<Arc<Listing>>,
    walking: Option<Running>,
}

impl Folder {
    fn new(hide: Arc<Matcher>) -> Self {
        Folder { hide, done: None, partial: None, walking: None }
    }
    fn walk_is(&self, cancel: &Arc<AtomicBool>) -> bool {
        self.walking.as_ref().is_some_and(|w| Arc::ptr_eq(&w.cancel, cancel))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        if let Some(w) = &self.walking {
            w.cancel.store(true, Ordering::Relaxed);
        }
    }
}

struct Branch {
    name: Option<String>,
    /// When git last answered; `None` until it has.
    at: Option<Stamp>,
    /// When the running git check started.
    checking: Option<Instant>,
}

pub(crate) type Brancher = dyn Fn(&str) -> Option<String> + Send + Sync;

pub struct Cache {
    limits: Limits,
    walker: Arc<Walker>,
    brancher: Arc<Brancher>,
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

/// Clears a walk's `walking` when its thread ends without storing a result, a panic included.
struct EndOfWalk {
    cache: Arc<Cache>,
    base: String,
    cancel: Arc<AtomicBool>,
}

impl Drop for EndOfWalk {
    fn drop(&mut self) {
        if let Some(f) = self.cache.lock().get_mut(&self.base).filter(|f| f.walk_is(&self.cancel)) {
            f.walking = None;
            f.partial = None;
        }
        self.cache.finished.notify_all();
    }
}

fn lock_branches(m: &Mutex<HashMap<String, Branch>>) -> MutexGuard<'_, HashMap<String, Branch>> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keeps `branch` for `repo`. A new repository past `max` evicts the one answered longest ago,
/// one git has not answered yet first.
fn put_branch(b: &mut HashMap<String, Branch>, max: usize, repo: &str, branch: Branch) {
    while !b.contains_key(repo) && b.len() >= max.max(1) {
        let Some(oldest) = b.iter().min_by_key(|(_, v)| v.at.map(|s| s.mono)).map(|(k, _)| k.clone()) else { break };
        b.remove(&oldest);
    }
    b.insert(repo.to_string(), branch);
}

fn store_branch(branches: &Mutex<HashMap<String, Branch>>, max: usize, repo: &str, name: Option<String>) {
    put_branch(&mut lock_branches(branches), max, repo, Branch { name, at: Some(Stamp::now()), checking: None });
}

impl Cache {
    pub fn new(limits: Limits) -> Arc<Self> {
        Self::with(limits, Arc::new(walk), Arc::new(git_ops::current_branch))
    }

    /// A cache with its own walk and branch lookup.
    pub(crate) fn with(limits: Limits, walker: Arc<Walker>, brancher: Arc<Brancher>) -> Arc<Self> {
        Arc::new(Cache {
            limits,
            walker,
            brancher,
            folders: Mutex::default(),
            finished: Condvar::new(),
            branches: Arc::default(),
            walks: AtomicUsize::new(0),
        })
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Folder>> {
        self.folders.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn served(&self, listing: &Arc<Listing>, at: &Stamp) -> Served {
        let age = at.age();
        Served { listing: listing.clone(), stale: age >= self.limits.ttl, age }
    }

    /// The listing of the folder `base` inside the open folder `root`, keyed by its path, so another
    /// open folder never reads it. A listing made with other hide rules is dropped and its walk
    /// cancelled. Past `max_folders`, idle folders are dropped, others before `root` and oldest first;
    /// when every folder has a walk running, `base` is answered empty without being kept.
    pub fn get(self: &Arc<Self>, root: &str, base: &str, hide: Arc<Matcher>) -> Result<Served, String> {
        if !Path::new(base).is_dir() {
            return Err(format!("{base}: not a directory"));
        }
        let mut folders = self.lock();
        let hung = self.limits.max_walk + self.limits.watchdog_slack;
        for f in folders.values_mut() {
            if let Some(w) = f.walking.take_if(|w| w.started.elapsed() > hung) {
                w.cancel.store(true, Ordering::Relaxed);
                f.partial = None;
            }
        }
        if !folders.contains_key(base) {
            while folders.len() >= self.limits.max_folders {
                let idle = folders.iter().filter(|(_, f)| f.walking.is_none());
                let victim = idle.min_by_key(|(k, f)| (k.as_str() == root, f.done.as_ref().map(|d| d.1.mono))).map(|(k, _)| k.clone());
                match victim {
                    Some(k) => drop(folders.remove(&k)),
                    None => return Ok(Served::empty()),
                }
            }
        }
        let running = folders.values().filter(|f| f.walking.is_some()).count();
        let folder = folders.entry(base.to_string()).or_insert_with(|| Folder::new(hide.clone()));
        if !Arc::ptr_eq(&folder.hide, &hide) {
            *folder = Folder::new(hide.clone());
        }
        if let Some((listing, at)) = &folder.done
            && at.age() < self.limits.ttl
        {
            return Ok(self.served(listing, at));
        }
        if folder.walking.is_none() && running < self.limits.max_walks {
            self.start(folder, base, &hide);
        }
        if let Some((listing, at)) = &folder.done {
            return Ok(self.served(listing, at));
        }
        if folder.walking.is_none() {
            return Ok(Served::empty());
        }
        let deadline = Instant::now() + self.limits.cold_wait;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            folders = self.finished.wait_timeout(folders, left).unwrap_or_else(|e| e.into_inner()).0;
            let Some(folder) = folders.get(base).filter(|f| Arc::ptr_eq(&f.hide, &hide)) else {
                return Ok(Served::empty());
            };
            if let Some((listing, at)) = &folder.done {
                return Ok(self.served(listing, at));
            }
            if Instant::now() >= deadline || folder.walking.is_none() {
                let listing = folder.partial.clone().unwrap_or_else(|| Served::empty().listing);
                return Ok(Served { listing, stale: true, age: Duration::ZERO });
            }
        }
    }

    /// Starts a background walk of `base` for `folder`; a thread that cannot start leaves no walk.
    fn start(self: &Arc<Self>, folder: &mut Folder, base: &str, hide: &Arc<Matcher>) {
        let cancel = Arc::new(AtomicBool::new(false));
        folder.walking = Some(Running { cancel: cancel.clone(), started: Instant::now() });
        self.walks.fetch_add(1, Ordering::Relaxed);
        let (cache, base, hide) = (self.clone(), base.to_string(), hide.clone());
        let spawned = std::thread::Builder::new().name("margin-walk".into()).spawn(move || {
            let end = EndOfWalk { cache: cache.clone(), base: base.clone(), cancel: cancel.clone() };
            cache.refresh(&base, &hide, &cancel);
            drop(end);
        });
        if spawned.is_err() {
            folder.walking = None;
        }
    }

    /// Runs one walk and stores it, stamped with its start, unless the folder was dropped,
    /// replaced or abandoned meanwhile.
    fn refresh(&self, base: &str, hide: &Matcher, cancel: &Arc<AtomicBool>) {
        let started = Stamp::now();
        let result = (self.walker)(base, hide, &self.limits, cancel, &mut |partial| {
            if let Some(f) = self.lock().get_mut(base).filter(|f| f.walk_is(cancel)) {
                f.partial = Some(Arc::new(partial));
            }
        });
        let mut folders = self.lock();
        let is_current = folders.get(base).is_some_and(|f| f.walk_is(cancel));
        match result {
            Ok(listing) if is_current => {
                if let Some(f) = folders.get_mut(base) {
                    f.walking = None;
                    f.partial = None;
                    f.done = Some((Arc::new(listing), started));
                }
            }
            // The folder went away during the walk: forget it.
            Err(_) if is_current => drop(folders.remove(base)),
            _ => {}
        }
        self.finished.notify_all();
    }

    /// The branch git names in `repo` (`git rev-parse --abbrev-ref HEAD`), and whether that answer
    /// is `ttl` old or older. The first ask, and any ask while it runs, waits up to `git_timeout`
    /// for git and answers `None`, stale, when it does not finish. A later ask returns the last answer at once; once it is
    /// stale, one background check replaces it, and a check running past `git_timeout` no longer
    /// blocks a new one.
    pub fn branch(&self, repo: &str) -> (Option<String>, bool) {
        let (limits, branches, brancher) = (self.limits, self.branches.clone(), self.brancher.clone());
        let check = move |repo: String| {
            let name = brancher(&repo);
            store_branch(&branches, limits.max_folders, &repo, name.clone());
            name
        };
        let mut b = lock_branches(&self.branches);
        // Another request's first check is running: wait for its answer, within the same timeout.
        while let Some(since) = b.get(repo).filter(|e| e.at.is_none()).and_then(|e| e.checking)
            && since.elapsed() < limits.git_timeout
        {
            drop(b);
            std::thread::sleep(Duration::from_millis(5));
            b = lock_branches(&self.branches);
        }
        if let Some(entry) = b.get_mut(repo) {
            let stale = entry.at.is_none_or(|s| s.age() >= limits.ttl);
            if stale && entry.checking.is_none_or(|t| t.elapsed() > limits.git_timeout) {
                entry.checking = Some(Instant::now());
                let repo = repo.to_string();
                let _ = std::thread::Builder::new().name("margin-branch".into()).spawn(move || drop(check(repo)));
            }
            return (entry.name.clone(), stale);
        }
        put_branch(&mut b, limits.max_folders, repo, Branch { name: None, at: None, checking: Some(Instant::now()) });
        drop(b);
        let (tx, rx) = mpsc::channel();
        let repo = repo.to_string();
        let _ = std::thread::Builder::new().name("margin-branch".into()).spawn(move || {
            let _ = tx.send(check(repo));
        });
        match rx.recv_timeout(limits.git_timeout) {
            Ok(name) => (name, false),
            Err(_) => (None, true),
        }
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

    #[cfg(test)]
    fn has(&self, base: &str) -> bool {
        self.lock().contains_key(base)
    }

    #[cfg(test)]
    fn branch_repos(&self) -> Vec<String> {
        let mut k: Vec<String> = lock_branches(&self.branches).keys().cloned().collect();
        k.sort();
        k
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
            let served = cache.get(base, base, hide.clone()).unwrap();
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
        assert_eq!(served.listing.recent, all[..LIMITS.recent_keep]);
        assert_eq!(served.listing.notes, notes[..LIMITS.notes_keep]);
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
        let first = cache.get(&root, &root, hide.clone()).unwrap();
        assert!(!first.stale);
        assert_eq!(names(&first.listing.notes), ["first.md"]);
        fs::write(Path::new(&root).join("second.md"), "2").unwrap();
        let cached = cache.get(&root, &root, hide.clone()).unwrap();
        assert!(!cached.stale);
        assert_eq!(names(&cached.listing.notes), ["first.md"], "served from the cache inside the TTL");
        assert_eq!(cache.walks(), 1);
        std::thread::sleep(Duration::from_millis(250));
        let expired = cache.get(&root, &root, hide.clone()).unwrap();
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
                sc.spawn(|| cache.get(&root, &root, hide.clone()).unwrap());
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
        let cold = cache.get(&root, &root, hide.clone()).unwrap();
        let took = started.elapsed();
        assert!(took < Duration::from_millis(20 + 200), "blocked {took:?}");
        assert!(cold.stale, "a 29,220-file walk does not finish in 20 ms");
        assert!(cold.listing.recent.len() <= LIMITS.recent_keep);
        let done = fresh(&cache, &root, &hide);
        assert!(!done.stale && !done.listing.truncated);
        assert_eq!(done.listing.recent, fs_ops::recent_files(&root, LIMITS.recent_keep, true, 0.0, &hide, false).unwrap().files);
    }

    #[test]
    fn a_running_walk_shares_partial_results_marked_truncated() {
        let root = s(perf_tree::large().root());
        let mut partials = vec![];
        let budget = Limits { publish_every: 1000, ..LIMITS };
        let full = walk(&root, &defaults(), &budget, &AtomicBool::new(false), &mut |p| partials.push(p)).unwrap();
        assert!(partials.len() >= perf_tree::large().visible_files / 1000, "every entry counts, folders included");
        assert!(partials.iter().all(|p| p.truncated && p.recent.len() == LIMITS.recent_keep));
        assert!(partials.windows(2).all(|w| w[0].notes_total <= w[1].notes_total));
        assert!(!full.truncated);
    }

    #[test]
    fn a_walk_stops_at_its_file_or_time_budget_and_says_so() {
        let root = s(perf_tree::large().root());
        let never = AtomicBool::new(false);
        let by_files = walk(&root, &defaults(), &Limits { max_entries: 100, ..LIMITS }, &never, &mut |_| {}).unwrap();
        assert!(by_files.truncated);
        assert_eq!(by_files.recent.len(), LIMITS.recent_keep);
        assert!(by_files.notes_total < perf_tree::large().notes);
        let by_time = walk(&root, &defaults(), &Limits { max_walk: Duration::ZERO, ..LIMITS }, &never, &mut |_| {}).unwrap();
        assert!(by_time.truncated);
        assert!(by_time.recent.is_empty(), "the root folder is the first entry, then the clock stops it");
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
        let dirs: Vec<_> = (0..LIMITS.max_folders + 4).map(|_| small_root()).collect();
        for (_, root) in &dirs {
            fresh(&cache, root, &hide);
        }
        assert_eq!(cache.folder_count(), LIMITS.max_folders);
        let walks = cache.walks();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!((cache.walks(), cache.walking()), (walks, 0), "no walk without a request");
    }

    #[test]
    fn forty_concurrent_folders_keep_the_folder_bound_and_the_walk_cap() {
        let dirs: Vec<_> = (0..40).map(|_| small_root()).collect();
        let cache = Cache::new(limits(60_000, 0));
        let hide = defaults();
        let peak = AtomicUsize::new(0);
        std::thread::scope(|sc| {
            for (_, root) in &dirs {
                let (cache, hide, peak) = (&cache, &hide, &peak);
                sc.spawn(move || {
                    let _ = cache.get(root, root, hide.clone());
                    peak.fetch_max(cache.walking(), Ordering::Relaxed);
                });
            }
        });
        assert!(cache.folder_count() <= LIMITS.max_folders, "{} folders", cache.folder_count());
        assert!(peak.load(Ordering::Relaxed) <= 2, "{} walks at once", peak.load(Ordering::Relaxed));
    }

    #[test]
    fn a_missing_folder_is_an_error() {
        let cache = Cache::new(LIMITS);
        assert!(cache.get("/nonexistent/margin-test", "/nonexistent/margin-test", defaults()).is_err());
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
        assert_eq!(cache.branch(&root).0.as_deref(), Some("main"));
        let asked = Instant::now();
        git(&["checkout", "-q", "-b", "other"]);
        assert!(asked.elapsed() < ttl, "the checkout took the whole TTL");
        assert_eq!(cache.branch(&root).0.as_deref(), Some("main"), "inside the TTL");
        std::thread::sleep((ttl + Duration::from_millis(50)).saturating_sub(asked.elapsed()));
        assert_eq!(cache.branch(&root).0.as_deref(), Some("main"), "the last answer while git runs again");
        let started = Instant::now();
        while cache.branch(&root).0.as_deref() != Some("other") && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(cache.branch(&root).0.as_deref(), Some("other"));
    }

    // --- budgets, watchdog and generations, with stand-in walks --------------------------------

    /// A listing a stand-in walk returns, told apart by `notes_total`.
    fn marked(n: usize) -> Listing {
        Listing { notes_total: n, ..Listing::default() }
    }

    fn stand_in(f: impl Fn(&AtomicBool) -> Result<Listing, String> + Send + Sync + 'static) -> Arc<Walker> {
        Arc::new(move |_: &str, _: &Matcher, _: &Limits, cancel: &AtomicBool, _: &mut dyn FnMut(Listing)| f(cancel))
    }

    fn with_walker(limits: Limits, walker: Arc<Walker>) -> Arc<Cache> {
        Cache::with(limits, walker, Arc::new(git_ops::current_branch))
    }

    /// Waits until `cond` holds, at most 10 s.
    fn until(cond: impl Fn() -> bool) {
        let started = Instant::now();
        while !cond() && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn folders_and_hidden_files_count_against_the_entry_and_time_budgets() {
        let d = tempdir().unwrap();
        for i in 0..6000 {
            let dir = d.path().join(format!("d{}/e{i}", i % 60));
            fs::create_dir_all(&dir).unwrap();
            if i % 2 == 0 {
                fs::write(dir.join(".DS_Store"), "x").unwrap();
            }
        }
        let base = s(d.path());
        let never = AtomicBool::new(false);
        let full = walk(&base, &defaults(), &LIMITS, &never, &mut |_| {}).unwrap();
        assert!(!full.truncated && full.recent.is_empty(), "only folders and hidden files");
        for budget in [Limits { max_entries: 1, ..LIMITS }, Limits { max_walk: Duration::ZERO, ..LIMITS }] {
            let started = Instant::now();
            let cut = walk(&base, &defaults(), &budget, &never, &mut |_| {}).unwrap();
            assert!(cut.truncated, "{budget:?}");
            assert!(started.elapsed() < Duration::from_millis(200), "stopped at once, took {:?}", started.elapsed());
        }
    }

    #[test]
    fn a_cancelled_walk_stops_and_says_it_is_truncated() {
        let root = s(perf_tree::large().root());
        let cut = walk(&root, &defaults(), &LIMITS, &AtomicBool::new(true), &mut |_| {}).unwrap();
        assert!(cut.truncated);
        assert!(cut.recent.is_empty() && cut.notes_total == 0);
    }

    #[test]
    fn a_hung_walk_is_abandoned_and_its_late_result_never_stored() {
        let (_d, root) = small_root();
        let release = Arc::new(AtomicBool::new(false));
        let calls = Arc::new(AtomicUsize::new(0));
        let walker = stand_in({
            let (release, calls) = (release.clone(), calls.clone());
            move |_| {
                if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                    // Hangs, ignoring its cancel flag, like a read on a stalled volume.
                    while !release.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    return Ok(marked(1));
                }
                Ok(marked(2))
            }
        });
        let budget = Limits { max_walk: Duration::from_millis(50), watchdog_slack: Duration::from_millis(50), ..limits(60_000, 0) };
        let cache = with_walker(budget, walker);
        let hide = defaults();
        assert!(cache.get(&root, &root, hide.clone()).unwrap().stale);
        assert_eq!(cache.walking(), 1);
        until(|| calls.load(Ordering::SeqCst) == 1);
        std::thread::sleep(Duration::from_millis(150));
        cache.get(&root, &root, hide.clone()).unwrap();
        assert_eq!(cache.walks(), 2, "the hung walk was abandoned and another started");
        until(|| cache.walking() == 0);
        assert_eq!(cache.get(&root, &root, hide.clone()).unwrap().listing.notes_total, 2);
        release.store(true, Ordering::SeqCst);
        until(|| calls.load(Ordering::SeqCst) >= 2);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(cache.get(&root, &root, hide).unwrap().listing.notes_total, 2, "the abandoned walk's result is dropped");
    }

    #[test]
    fn a_walk_that_panics_leaves_no_walk_running_and_the_next_request_walks_again() {
        let (_d, root) = small_root();
        let calls = Arc::new(AtomicUsize::new(0));
        let walker = stand_in({
            let calls = calls.clone();
            move |_| {
                if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                    panic!("a walk that panics (expected in this test)");
                }
                Ok(marked(7))
            }
        });
        let cache = with_walker(limits(60_000, 2000), walker);
        let first = cache.get(&root, &root, defaults()).unwrap();
        assert!(first.stale && first.listing.truncated, "answered without a listing");
        until(|| cache.walking() == 0);
        assert_eq!(cache.walking(), 0);
        let second = cache.get(&root, &root, defaults()).unwrap();
        assert_eq!((cache.walks(), second.listing.notes_total), (2, 7));
    }

    #[test]
    fn a_walk_whose_folder_vanished_leaves_no_folder_and_no_walk() {
        let (_d, root) = small_root();
        let cache = with_walker(limits(60_000, 2000), stand_in(|_| Err("gone".to_string())));
        let served = cache.get(&root, &root, defaults()).unwrap();
        assert!(served.stale && served.listing.truncated);
        until(|| cache.folder_count() == 0);
        assert_eq!((cache.folder_count(), cache.walking()), (0, 0));
    }

    #[test]
    fn new_hide_rules_cancel_the_old_walk_and_its_result_never_lands_in_the_new_listing() {
        let (_d, root) = small_root();
        let saw_cancel = Arc::new(AtomicBool::new(false));
        let calls = Arc::new(AtomicUsize::new(0));
        let walker = stand_in({
            let (saw_cancel, calls) = (saw_cancel.clone(), calls.clone());
            move |cancel| {
                if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                    let started = Instant::now();
                    while !cancel.load(Ordering::SeqCst) && started.elapsed() < Duration::from_secs(5) {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    saw_cancel.store(cancel.load(Ordering::SeqCst), Ordering::SeqCst);
                    // Give the new walk time to finish first, then try to land on top of it.
                    std::thread::sleep(Duration::from_millis(100));
                    return Ok(marked(1));
                }
                Ok(marked(2))
            }
        });
        let cache = with_walker(limits(60_000, 0), walker);
        cache.get(&root, &root, defaults()).unwrap();
        until(|| calls.load(Ordering::SeqCst) == 1);
        let other = Arc::new(Matcher::none());
        cache.get(&root, &root, other.clone()).unwrap();
        until(|| saw_cancel.load(Ordering::SeqCst));
        assert!(saw_cancel.load(Ordering::SeqCst), "dropping the folder cancels its walk");
        std::thread::sleep(Duration::from_millis(250));
        let served = cache.get(&root, &root, other).unwrap();
        assert_eq!((served.stale, served.listing.notes_total), (false, 2));
    }

    #[test]
    fn freshness_and_age_count_from_the_start_of_the_walk() {
        let (_d, root) = small_root();
        let slow = || stand_in(|_| {
            std::thread::sleep(Duration::from_millis(300));
            Ok(marked(1))
        });
        let long = with_walker(limits(60_000, 3000), slow());
        let served = long.get(&root, &root, defaults()).unwrap();
        assert!(!served.stale && served.age >= Duration::from_millis(300), "{served:?}");
        let short = with_walker(limits(200, 3000), slow());
        let served = short.get(&root, &root, defaults()).unwrap();
        assert!(served.stale && served.age >= Duration::from_millis(300), "a walk longer than the TTL is stale at once: {served:?}");
    }

    #[test]
    fn eviction_drops_the_oldest_idle_folder_and_keeps_the_open_root() {
        let small = Limits { max_folders: 3, ..limits(60_000, 2000) };
        let dirs: Vec<_> = (0..5).map(|_| small_root()).collect();
        let p: Vec<&str> = dirs.iter().map(|(_, r)| r.as_str()).collect();
        let cache = Cache::new(small);
        let hide = defaults();
        for d in &p[..3] {
            fresh_in(&cache, p[0], d, &hide);
        }
        fresh_in(&cache, p[0], p[3], &hide);
        assert!(cache.has(p[0]), "the open root stays although it is the oldest");
        assert!(!cache.has(p[1]), "the oldest other folder goes");
        assert!(cache.has(p[2]) && cache.has(p[3]));
        fresh_in(&cache, p[4], p[4], &hide);
        assert!(!cache.has(p[0]) && cache.has(p[3]), "under another root, the oldest goes: {}", cache.folder_count());
    }

    fn fresh_in(cache: &Arc<Cache>, root: &str, base: &str, hide: &Arc<Matcher>) {
        until(|| !cache.get(root, base, hide.clone()).unwrap().stale);
    }

    #[test]
    fn a_full_cache_with_every_walk_running_answers_without_keeping_the_folder() {
        let release = Arc::new(AtomicBool::new(false));
        let walker = stand_in({
            let release = release.clone();
            move |_| {
                until(|| release.load(Ordering::SeqCst));
                Ok(marked(1))
            }
        });
        let small = Limits { max_folders: 2, max_walks: 2, ..limits(60_000, 0) };
        let cache = with_walker(small, walker);
        let dirs: Vec<_> = (0..3).map(|_| small_root()).collect();
        for (_, d) in &dirs[..2] {
            cache.get(d, d, defaults()).unwrap();
        }
        assert_eq!(cache.walking(), 2);
        let third = cache.get(&dirs[2].1, &dirs[2].1, defaults()).unwrap();
        assert!(third.stale && third.listing.truncated);
        assert!(!cache.has(&dirs[2].1) && cache.folder_count() == 2 && cache.walks() == 2);
        release.store(true, Ordering::SeqCst);
        until(|| cache.walking() == 0);
    }

    #[test]
    fn the_branch_cache_evicts_the_oldest_repository_and_flags_a_stale_answer() {
        let small = Limits { max_folders: 2, ttl: Duration::from_millis(100), ..LIMITS };
        let cache = Cache::with(small, Arc::new(walk), Arc::new(|repo: &str| Some(repo.to_string())));
        assert_eq!(cache.branch("r1"), (Some("r1".to_string()), false));
        std::thread::sleep(Duration::from_millis(5));
        cache.branch("r2");
        cache.branch("r3");
        assert_eq!(cache.branch_repos(), ["r2", "r3"]);
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(cache.branch("r3"), (Some("r3".to_string()), true));
    }

    #[test]
    fn a_hung_git_answers_none_within_the_timeout_and_a_later_ask_checks_again() {
        let calls = Arc::new(AtomicUsize::new(0));
        let brancher = {
            let calls = calls.clone();
            Arc::new(move |_: &str| {
                calls.fetch_add(1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_secs(3));
                Some("late".to_string())
            })
        };
        let cache = Cache::with(Limits { git_timeout: Duration::from_millis(100), ..LIMITS }, Arc::new(walk), brancher);
        for ask in 0..2 {
            let started = Instant::now();
            assert_eq!(cache.branch("repo"), (None, true), "ask {ask}");
            assert!(started.elapsed() < Duration::from_millis(1000), "ask {ask} took {:?}", started.elapsed());
        }
        until(|| calls.load(Ordering::SeqCst) >= 2);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(calls.load(Ordering::SeqCst), 2, "a check past the timeout no longer blocks one more, and only one");
    }

    #[test]
    fn a_cold_waiter_never_gets_a_listing_made_under_other_hide_rules() {
        let (_d, root) = small_root();
        let calls = Arc::new(AtomicUsize::new(0));
        let walker = stand_in({
            let calls = calls.clone();
            move |cancel| {
                if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                    until(|| cancel.load(Ordering::SeqCst));
                    return Ok(marked(1));
                }
                Ok(marked(2))
            }
        });
        let cache = with_walker(limits(60_000, 3000), walker);
        let waiter = std::thread::spawn({
            let (cache, root) = (cache.clone(), root.clone());
            move || cache.get(&root, &root, defaults()).unwrap()
        });
        until(|| calls.load(Ordering::SeqCst) == 1);
        std::thread::sleep(Duration::from_millis(50));
        let other = cache.get(&root, &root, Arc::new(Matcher::none())).unwrap();
        let waited = waiter.join().unwrap();
        assert_eq!(waited.listing.notes_total, 0, "the waiter's rules were replaced: {waited:?}");
        assert!(waited.stale);
        assert_eq!(other.listing.notes_total, 2);
    }

    #[test]
    fn a_stamp_ages_by_the_wall_clock_too_so_a_sleep_counts() {
        let before_sleep = Stamp { mono: Instant::now(), wall: SystemTime::now() - Duration::from_secs(600) };
        assert!(before_sleep.age() >= Duration::from_secs(600));
        let clock_moved_back = Stamp { mono: Instant::now() - Duration::from_millis(50), wall: SystemTime::now() + Duration::from_secs(600) };
        assert!(clock_moved_back.age() >= Duration::from_millis(50), "the monotonic clock still counts");
    }
}
