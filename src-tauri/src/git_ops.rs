//! Git queries and `fetch`. Nothing here changes a working tree, a branch or the index.

use crate::hidden::Matcher;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const FETCH_TIMEOUT: Duration = Duration::from_secs(60);

fn git(root: &str) -> Command {
    let mut c = Command::new("git");
    c.args(["-C", root, "-c", "core.quotepath=false", "-c", "color.ui=never"])
        // Never prompt, and never take the index lock: this runs while the user works.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0");
    c
}

fn run(root: &str, args: &[&str]) -> Result<String, String> {
    let out = git(root)
        .args(args)
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(err.trim().lines().last().unwrap_or("git failed").to_string())
    }
}

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct BranchInfo {
    pub name: String,
    pub remote: bool,
    pub current: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// The upstream branch no longer exists on the remote.
    pub gone: bool,
    pub sha: String,
    pub date: i64,
    pub subject: String,
}

#[derive(Serialize, Debug, Default)]
pub struct GitInfo {
    pub is_repo: bool,
    pub head_sha: String,
    /// Branch name, or the short sha when HEAD is detached.
    pub head_label: String,
    pub current: Option<String>,
    pub default_branch: Option<String>,
    pub branches: Vec<BranchInfo>,
    pub tags: Vec<String>,
    pub remotes: Vec<String>,
    /// Seconds since the Unix epoch of the last fetch, if there was one.
    pub last_fetch: Option<f64>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ChangedFile {
    /// Relative to the root the query ran in.
    pub path: String,
    pub old_path: Option<String>,
    /// `added`, `modified`, `deleted` or `renamed`.
    pub status: String,
    pub added: Option<u32>,
    pub deleted: Option<u32>,
    pub binary: bool,
}

#[derive(Serialize, Debug)]
pub struct Compare {
    /// The commit the diff starts from, after any merge-base adjustment.
    pub base_sha: String,
    /// `None` means the working tree.
    pub compare_sha: Option<String>,
    pub files: Vec<ChangedFile>,
    /// Changed files the hide filter held back; `added` and `deleted` leave them out.
    pub hidden_files: Vec<ChangedFile>,
    pub added: u32,
    pub deleted: u32,
}

/// Parses `%(upstream:track)`: `[ahead 1, behind 2]`, `[ahead 1]`, `[behind 2]`, `[gone]` or empty.
pub fn parse_track(track: &str) -> (u32, u32, bool) {
    let inner = track.trim().trim_start_matches('[').trim_end_matches(']');
    if inner == "gone" {
        return (0, 0, true);
    }
    let (mut ahead, mut behind) = (0, 0);
    for part in inner.split(',').map(str::trim) {
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.parse().unwrap_or(0);
        }
    }
    (ahead, behind, false)
}

pub fn info(root: &str) -> GitInfo {
    if run(root, &["rev-parse", "--show-toplevel"]).is_err() {
        return GitInfo::default();
    }
    let head_sha = run(root, &["rev-parse", "HEAD"]).unwrap_or_default().trim().to_string();
    let current = run(root, &["symbolic-ref", "--short", "-q", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let head_label = current
        .clone()
        .unwrap_or_else(|| head_sha.chars().take(7).collect());

    let format = "%(HEAD)%09%(refname)%09%(upstream:short)%09%(upstream:track)%09%(objectname:short)%09%(committerdate:unix)%09%(subject)";
    let mut branches = Vec::new();
    let refs = run(
        root,
        &["for-each-ref", "--sort=-committerdate", &format!("--format={format}"), "refs/heads", "refs/remotes"],
    )
    .unwrap_or_default();
    for line in refs.lines() {
        let f: Vec<&str> = line.splitn(7, '\t').collect();
        if f.len() < 7 {
            continue;
        }
        let (name, remote) = if let Some(n) = f[1].strip_prefix("refs/heads/") {
            (n.to_string(), false)
        } else if let Some(n) = f[1].strip_prefix("refs/remotes/") {
            (n.to_string(), true)
        } else {
            continue;
        };
        if remote && name.ends_with("/HEAD") {
            continue;
        }
        let (ahead, behind, gone) = parse_track(f[3]);
        branches.push(BranchInfo {
            name,
            remote,
            current: f[0] == "*",
            upstream: Some(f[2].to_string()).filter(|s| !s.is_empty()),
            ahead,
            behind,
            gone,
            sha: f[4].to_string(),
            date: f[5].parse().unwrap_or(0),
            subject: f[6].to_string(),
        });
    }

    let tags = run(root, &["tag", "--sort=-creatordate"])
        .unwrap_or_default()
        .lines()
        .take(100)
        .map(String::from)
        .collect();
    let remotes = run(root, &["remote"])
        .unwrap_or_default()
        .lines()
        .map(String::from)
        .collect();

    let default_branch = run(root, &["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            ["main", "master"]
                .iter()
                .find(|n| branches.iter().any(|b| !b.remote && b.name == **n))
                .map(|n| n.to_string())
        })
        .or_else(|| current.clone());

    let last_fetch = run(root, &["rev-parse", "--absolute-git-dir"])
        .ok()
        .and_then(|d| fs::metadata(Path::new(d.trim()).join("FETCH_HEAD")).ok())
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64());

    GitInfo {
        is_repo: true,
        head_sha,
        head_label,
        current,
        default_branch,
        branches,
        tags,
        remotes,
        last_fetch,
    }
}

/// Resolves a branch, tag or commit to a full commit sha.
fn resolve(root: &str, rev: &str) -> Result<String, String> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains(['\n', '\0']) {
        return Err(format!("not a valid revision: {rev:?}"));
    }
    run(root, &["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")])
        .map(|s| s.trim().to_string())
        .map_err(|_| format!("unknown revision: {rev}"))
}

fn split_nul(raw: &str) -> Vec<&str> {
    raw.split('\0').collect()
}

fn status_name(code: &str) -> &'static str {
    match code.chars().next() {
        Some('A') => "added",
        Some('D') => "deleted",
        Some('R') | Some('C') => "renamed",
        _ => "modified",
    }
}

/// Parses `git diff --name-status -z`.
fn parse_name_status(raw: &str) -> Vec<ChangedFile> {
    let mut files = Vec::new();
    let mut tokens = split_nul(raw).into_iter();
    while let Some(code) = tokens.next() {
        if code.is_empty() {
            continue;
        }
        let renamed = code.starts_with('R') || code.starts_with('C');
        let Some(first) = tokens.next() else { break };
        let (path, old_path) = if renamed {
            let Some(second) = tokens.next() else { break };
            (second.to_string(), Some(first.to_string()))
        } else {
            (first.to_string(), None)
        };
        files.push(ChangedFile {
            path,
            old_path,
            status: status_name(code).to_string(),
            added: None,
            deleted: None,
            binary: false,
        });
    }
    files
}

/// Parses `git diff --numstat -z` into new path -> (added, deleted); `None` counts mean binary.
fn parse_numstat(raw: &str) -> HashMap<String, (Option<u32>, Option<u32>)> {
    let mut map = HashMap::new();
    let mut tokens = split_nul(raw).into_iter();
    while let Some(entry) = tokens.next() {
        let mut parts = entry.splitn(3, '\t');
        let (Some(a), Some(d), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let path = if path.is_empty() {
            // rename: the next two tokens are the old and new path
            let _old = tokens.next();
            tokens.next().unwrap_or_default()
        } else {
            path
        };
        map.insert(path.to_string(), (a.parse().ok(), d.parse().ok()));
    }
    map
}

fn line_count(path: &Path) -> Option<u32> {
    let mut buf = Vec::new();
    fs::File::open(path).ok()?.take(2 * 1024 * 1024).read_to_end(&mut buf).ok()?;
    if buf.contains(&0) {
        return None;
    }
    Some(buf.split(|&b| b == b'\n').filter(|l| !l.is_empty()).count() as u32)
}

/// Line counts of untracked files, kept while a file's size and mtime stay the same so a refresh
/// only reads the files that changed.
#[derive(Default)]
struct LineCountCache(HashMap<PathBuf, (SystemTime, u64, Option<u32>)>);

impl LineCountCache {
    fn count(&mut self, path: &Path) -> Option<u32> {
        let md = fs::metadata(path).ok()?;
        let stamp = (md.modified().ok()?, md.len());
        if let Some((mtime, len, lines)) = self.0.get(path)
            && (*mtime, *len) == stamp
        {
            return *lines;
        }
        let lines = line_count(path);
        self.0.insert(path.to_path_buf(), (stamp.0, stamp.1, lines));
        lines
    }

    /// Forgets files that are no longer in `keep`.
    fn retain_only(&mut self, keep: &std::collections::HashSet<PathBuf>) {
        self.0.retain(|p, _| keep.contains(p));
    }
}

static LINE_COUNTS: LazyLock<Mutex<LineCountCache>> = LazyLock::new(Mutex::default);

/// What changed going from `base` to `compare` (`None` = working tree).
/// With `since_fork`, the start is the merge-base, so changes that landed on `base` afterwards are hidden.
pub fn compare(
    root: &str,
    base: &str,
    compare: Option<&str>,
    since_fork: bool,
    hide: &Matcher,
) -> Result<Compare, String> {
    let base_sha = resolve(root, base)?;
    let compare_sha = compare.map(|c| resolve(root, c)).transpose()?;
    let start = if since_fork {
        let other = compare_sha.as_deref().unwrap_or("HEAD");
        run(root, &["merge-base", &base_sha, other])
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|_| base_sha.clone())
    } else {
        base_sha
    };

    let diff_args = vec!["diff", "--no-ext-diff", "--relative", "-M"];
    let mut tail: Vec<&str> = vec![&start];
    if let Some(c) = compare_sha.as_deref() {
        tail.push(c);
    }
    let run_diff = |mode: &str| -> Result<String, String> {
        let mut args = diff_args.clone();
        args.extend([mode, "-z"]);
        args.extend(tail.iter().copied());
        args.push("--");
        run(root, &args)
    };
    let mut files = parse_name_status(&run_diff("--name-status")?);
    let stats = parse_numstat(&run_diff("--numstat")?);

    for f in &mut files {
        if let Some((a, d)) = stats.get(&f.path) {
            f.added = *a;
            f.deleted = *d;
            f.binary = a.is_none() && d.is_none();
        }
    }

    if compare_sha.is_none() {
        let untracked = run(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
        let mut cache = LINE_COUNTS.lock().unwrap_or_else(|e| e.into_inner());
        let mut seen = std::collections::HashSet::new();
        for path in split_nul(&untracked).into_iter().filter(|p| !p.is_empty()) {
            let full = Path::new(root).join(path);
            let lines = cache.count(&full);
            seen.insert(full);
            files.push(ChangedFile {
                path: path.to_string(),
                old_path: None,
                status: "added".to_string(),
                added: lines,
                deleted: Some(0),
                binary: lines.is_none(),
            });
        }
        cache.retain_only(&seen);
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let (hidden_files, files): (Vec<_>, Vec<_>) = files.into_iter().partition(|f| hide.is_hidden_rel(&f.path, false));
    let added = files.iter().filter_map(|f| f.added).sum();
    let deleted = files.iter().filter_map(|f| f.deleted).sum();
    Ok(Compare { base_sha: start, compare_sha, files, hidden_files, added, deleted })
}

/// Unified diff of one file between `base_sha` (a resolved commit) and `compare` (`None` = working tree).
pub fn file_diff(
    root: &str,
    base_sha: &str,
    compare: Option<&str>,
    path: &str,
    old_path: Option<&str>,
) -> Result<String, String> {
    let base = resolve(root, base_sha)?;
    let compare = compare.map(|c| resolve(root, c)).transpose()?;
    let mut args = vec!["diff", "--no-ext-diff", "--no-color", "--relative", "-M", "-U5", &base];
    if let Some(c) = compare.as_deref() {
        args.push(c);
    }
    args.push("--");
    if let Some(old) = old_path {
        args.push(old);
    }
    args.push(path);
    let out = run(root, &args)?;
    if !out.is_empty() || compare.is_some() {
        return Ok(out);
    }

    // An untracked file has no diff against the index; show it as all-added.
    let output = git(root)
        .args(["diff", "--no-index", "--no-color", "-U5", "--", "/dev/null", path])
        .output()
        .map_err(|e| format!("git: {e}"))?;
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// `git fetch --all --prune`: updates remote-tracking refs only; the working tree and branches are untouched.
pub fn fetch(root: &str) -> Result<(), String> {
    let mut cmd = git(root);
    cmd.args(["fetch", "--all", "--prune", "--quiet"]);
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    let mut child = cmd
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("git fetch: {e}"))?;
    let mut stderr = child.stderr.take().ok_or("git fetch: no stderr")?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        s
    });

    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| format!("git fetch: {e}"))? {
            break status;
        }
        if started.elapsed() > FETCH_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("fetch timed out after {}s", FETCH_TIMEOUT.as_secs()));
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let err = reader.join().unwrap_or_default();
    if status.success() {
        Ok(())
    } else {
        Err(err.trim().lines().last().unwrap_or("git fetch failed").to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{TempDir, tempdir};

    fn g(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn repo() -> TempDir {
        let d = tempdir().unwrap();
        g(d.path(), &["init", "-q", "-b", "main"]);
        d
    }

    fn commit(dir: &Path, name: &str, content: &str) {
        let p = dir.join(name);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, content).unwrap();
        g(dir, &["add", "-A"]);
        g(dir, &["commit", "-q", "-m", &format!("edit {name}")]);
    }

    fn s(d: &TempDir) -> &str {
        d.path().to_str().unwrap()
    }

    fn names(c: &Compare) -> Vec<(&str, &str)> {
        c.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect()
    }

    #[test]
    fn parse_track_reads_ahead_behind_and_gone() {
        assert_eq!(parse_track("[ahead 2, behind 3]"), (2, 3, false));
        assert_eq!(parse_track("[ahead 1]"), (1, 0, false));
        assert_eq!(parse_track("[behind 4]"), (0, 4, false));
        assert_eq!(parse_track("[gone]"), (0, 0, true));
        assert_eq!(parse_track(""), (0, 0, false));
    }

    #[test]
    fn info_outside_a_repo_reports_not_a_repo() {
        let d = tempdir().unwrap();
        assert!(!info(s(&d)).is_repo);
    }

    #[test]
    fn info_lists_branches_tags_current_and_default_branch() {
        let d = repo();
        commit(d.path(), "a.txt", "1");
        g(d.path(), &["tag", "v1"]);
        g(d.path(), &["checkout", "-q", "-b", "feat"]);
        let i = info(s(&d));
        assert!(i.is_repo);
        assert_eq!(i.current.as_deref(), Some("feat"));
        assert_eq!(i.default_branch.as_deref(), Some("main"));
        assert_eq!(i.tags, ["v1"]);
        let names: Vec<_> = i.branches.iter().map(|b| (b.name.as_str(), b.current)).collect();
        assert!(names.contains(&("main", false)) && names.contains(&("feat", true)));
    }

    #[test]
    fn info_labels_a_detached_head_with_the_short_sha() {
        let d = repo();
        commit(d.path(), "a.txt", "1");
        g(d.path(), &["checkout", "-q", "--detach"]);
        let i = info(s(&d));
        assert_eq!(i.current, None);
        assert_eq!(i.head_label.len(), 7);
    }

    #[test]
    fn fetch_brings_remote_commits_into_view_without_touching_the_branch() {
        let remote = tempdir().unwrap();
        g(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        for d in [&a, &b] {
            g(d.path(), &["init", "-q", "-b", "main"]);
            g(d.path(), &["remote", "add", "origin", remote.path().to_str().unwrap()]);
        }
        commit(a.path(), "a.txt", "1");
        g(a.path(), &["push", "-q", "-u", "origin", "main"]);
        g(b.path(), &["pull", "-q", "origin", "main"]);
        g(b.path(), &["branch", "-q", "--set-upstream-to=origin/main", "main"]);
        let before = g(b.path(), &["rev-parse", "HEAD"]);

        commit(a.path(), "a.txt", "2");
        g(a.path(), &["push", "-q"]);
        fetch(s(&b)).unwrap();

        let main = info(s(&b)).branches.into_iter().find(|x| x.name == "main").unwrap();
        assert_eq!((main.ahead, main.behind), (0, 1));
        assert_eq!(g(b.path(), &["rev-parse", "HEAD"]), before, "fetch must not move the local branch");
        assert!(info(s(&b)).last_fetch.is_some());

        commit(b.path(), "b.txt", "local");
        let main = info(s(&b)).branches.into_iter().find(|x| x.name == "main").unwrap();
        assert_eq!((main.ahead, main.behind), (1, 1));
    }

    #[test]
    fn fetch_reports_an_unreachable_remote() {
        let d = repo();
        g(d.path(), &["remote", "add", "origin", "/nonexistent/path/repo.git"]);
        assert!(fetch(s(&d)).is_err());
    }

    #[test]
    fn compare_since_fork_hides_changes_that_landed_on_base_afterwards() {
        let d = repo();
        commit(d.path(), "base.txt", "1");
        g(d.path(), &["checkout", "-q", "-b", "feat"]);
        commit(d.path(), "feature.txt", "f");
        g(d.path(), &["checkout", "-q", "main"]);
        commit(d.path(), "later.txt", "l");

        let fork = compare(s(&d), "main", Some("feat"), true, &Matcher::none()).unwrap();
        assert_eq!(names(&fork), [("feature.txt", "added")]);

        let direct = compare(s(&d), "main", Some("feat"), false, &Matcher::none()).unwrap();
        assert_eq!(names(&direct), [("feature.txt", "added"), ("later.txt", "deleted")]);
    }

    #[test]
    fn compare_working_tree_includes_modified_deleted_and_untracked_files() {
        let d = repo();
        commit(d.path(), "keep.txt", "a\nb\n");
        commit(d.path(), "gone.txt", "x\n");
        fs::write(d.path().join("keep.txt"), "a\nb\nc\n").unwrap();
        fs::remove_file(d.path().join("gone.txt")).unwrap();
        fs::write(d.path().join("new.txt"), "1\n2\n").unwrap();

        let c = compare(s(&d), "HEAD", None, true, &Matcher::none()).unwrap();
        assert_eq!(
            names(&c),
            [("gone.txt", "deleted"), ("keep.txt", "modified"), ("new.txt", "added")]
        );
        let keep = c.files.iter().find(|f| f.path == "keep.txt").unwrap();
        assert_eq!((keep.added, keep.deleted), (Some(1), Some(0)));
        let new = c.files.iter().find(|f| f.path == "new.txt").unwrap();
        assert_eq!(new.added, Some(2));
        assert!(c.compare_sha.is_none());
    }

    #[test]
    fn compare_working_tree_sets_hidden_files_aside_and_leaves_totals_without_them() {
        let d = repo();
        commit(d.path(), "keep.txt", "a\n");
        fs::write(d.path().join("keep.txt"), "a\nb\n").unwrap();
        fs::write(d.path().join(".DS_Store"), "1\n2\n3\n").unwrap();
        fs::create_dir(d.path().join("__pycache__")).unwrap();
        fs::write(d.path().join("__pycache__/m.txt"), "x\n").unwrap();
        let hide = Matcher::from_spec(&crate::hidden::Spec::defaults());
        let c = compare(s(&d), "HEAD", None, true, &hide).unwrap();
        assert_eq!(names(&c), [("keep.txt", "modified")]);
        let hidden: Vec<_> = c.hidden_files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(hidden, [".DS_Store", "__pycache__/m.txt"]);
        assert_eq!((c.added, c.deleted), (1, 0));
    }

    #[test]
    fn compare_detects_a_rename() {
        let d = repo();
        commit(d.path(), "old.txt", "some stable content\nline two\nline three\n");
        g(d.path(), &["mv", "old.txt", "new.txt"]);
        g(d.path(), &["commit", "-q", "-m", "rename"]);
        let c = compare(s(&d), "HEAD~1", Some("HEAD"), false, &Matcher::none()).unwrap();
        assert_eq!(c.files.len(), 1);
        assert_eq!(c.files[0].status, "renamed");
        assert_eq!(c.files[0].old_path.as_deref(), Some("old.txt"));
        assert_eq!(c.files[0].path, "new.txt");
    }

    #[test]
    fn compare_marks_binary_files() {
        let d = repo();
        commit(d.path(), "a.txt", "1");
        fs::write(d.path().join("img.bin"), [0u8, 1, 2, 0]).unwrap();
        g(d.path(), &["add", "img.bin"]);
        g(d.path(), &["commit", "-q", "-m", "bin"]);
        let c = compare(s(&d), "HEAD~1", Some("HEAD"), false, &Matcher::none()).unwrap();
        assert!(c.files[0].binary);
    }

    #[test]
    fn compare_rejects_option_like_and_unknown_revisions() {
        let d = repo();
        commit(d.path(), "a.txt", "1");
        assert!(compare(s(&d), "--output=/tmp/x", None, false, &Matcher::none()).is_err());
        assert!(compare(s(&d), "no-such-branch", None, false, &Matcher::none()).is_err());
    }

    #[test]
    fn file_diff_returns_hunks_and_covers_untracked_files() {
        let d = repo();
        commit(d.path(), "a.txt", "one\ntwo\n");
        fs::write(d.path().join("a.txt"), "one\nTWO\n").unwrap();
        fs::write(d.path().join("u.txt"), "fresh\n").unwrap();

        let base = g(d.path(), &["rev-parse", "HEAD"]);
        let tracked = file_diff(s(&d), base.trim(), None, "a.txt", None).unwrap();
        assert!(tracked.contains("@@") && tracked.contains("-two") && tracked.contains("+TWO"));

        let untracked = file_diff(s(&d), base.trim(), None, "u.txt", None).unwrap();
        assert!(untracked.contains("+fresh"));
    }

    #[test]
    fn line_count_cache_recounts_only_when_the_file_changes_and_marks_binary() {
        let d = tempdir().unwrap();
        let text = d.path().join("a.txt");
        fs::write(&text, "one\n\ntwo\n").unwrap();
        let bin = d.path().join("b.bin");
        fs::write(&bin, [1u8, 0, 2]).unwrap();
        let mut cache = LineCountCache::default();
        assert_eq!(cache.count(&text), Some(2));
        assert_eq!(cache.count(&text), Some(2));
        assert_eq!(cache.count(&bin), None);
        fs::write(&text, "one\ntwo\nthree\nfour\n").unwrap();
        assert_eq!(cache.count(&text), Some(4));
        cache.retain_only(&std::iter::once(bin.clone()).collect());
        assert_eq!(cache.0.len(), 1);
        assert_eq!(cache.count(&d.path().join("missing")), None);
    }
}
