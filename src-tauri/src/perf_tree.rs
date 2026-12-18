//! A large synthetic folder for timing the bridge's reads, built once per test run.
//!
//! The shape follows a developer's `~/dev`: many git repositories, each with source folders, a
//! `.gitignore` that ignores `target/` and `*.log`, a `node_modules` folder, a `target` folder and a
//! few notes, plus macOS junk. Tests only read it.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
    time::{Duration, Instant, SystemTime},
};
use tempfile::TempDir;

pub const REPOS: usize = 60;
pub const SRC_DIRS: usize = 8;
pub const SRC_FILES: usize = 60;
pub const NOTES_PER_REPO: usize = 6;
/// The walk prunes `node_modules` and `target` at the folder, so their size does not change its cost.
pub const NODE_MODULES_FILES: usize = 50;
pub const TARGET_FILES: usize = 50;

/// What was built, for reports and for tests that check the counts.
pub struct Tree {
    _dir: TempDir,
    /// The canonical path, as the UI reports a root.
    root: PathBuf,
    /// Files the bridge's walk can see: not under `node_modules`, `.git` or an ignored path.
    pub visible_files: usize,
    pub notes: usize,
    /// Files under `node_modules` and `target`, which the walk skips.
    pub skipped_files: usize,
    pub build: Duration,
}

impl Tree {
    pub fn root(&self) -> &Path {
        &self.root
    }
}

fn write_aged(path: &Path, age: Duration) {
    fs::write(path, "x").unwrap();
    fs::File::options().write(true).open(path).unwrap().set_modified(SystemTime::now() - age).unwrap();
}

fn build_repo(repo: &Path, r: usize) {
    for d in 0..SRC_DIRS {
        let src = repo.join(format!("src/mod{d}"));
        fs::create_dir_all(&src).unwrap();
        for f in 0..SRC_FILES {
            fs::write(src.join(format!("f{f}.rs")), "x").unwrap();
        }
    }
    let docs = repo.join("docs");
    fs::create_dir_all(&docs).unwrap();
    for n in 0..NOTES_PER_REPO {
        // Distinct ages, older than every source file, so "newest first" has one right answer.
        write_aged(&docs.join(format!("note{n}.md")), Duration::from_secs((r * NOTES_PER_REPO + n) as u64 * 60 + 3600));
    }
    fs::write(repo.join(".gitignore"), "target/\n*.log\n").unwrap();
    fs::write(repo.join("build.log"), "x").unwrap();
    fs::write(repo.join(".DS_Store"), "x").unwrap();
    for p in 0..NODE_MODULES_FILES / 10 {
        let pkg = repo.join(format!("node_modules/pkg{p}"));
        fs::create_dir_all(&pkg).unwrap();
        for f in 0..10 {
            fs::write(pkg.join(format!("i{f}.js")), "x").unwrap();
        }
    }
    let target = repo.join("target/debug/deps");
    fs::create_dir_all(&target).unwrap();
    for f in 0..TARGET_FILES {
        fs::write(target.join(format!("d{f}.o")), "x").unwrap();
    }
    // An empty commit gives the branch a name `rev-parse --abbrev-ref HEAD` can report.
    for args in [&["init", "-q", "-b", "main"][..], &["commit", "-q", "--allow-empty", "-m", "init"]] {
        let out = Command::new("git")
            .arg("-C")
            .arg(repo)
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
    }
}

fn build() -> Tree {
    let started = Instant::now();
    let dir = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(dir.path()).unwrap();
    let repos: Vec<usize> = (0..REPOS).collect();
    std::thread::scope(|s| {
        for chunk in repos.chunks(REPOS.div_ceil(8)) {
            let root = &root;
            s.spawn(move || chunk.iter().for_each(|&r| build_repo(&root.join(format!("repo-{r:03}")), r)));
        }
    });
    Tree {
        _dir: dir,
        root,
        // Source files, notes and `.gitignore`; `build.log` is ignored and `.DS_Store` is hidden.
        visible_files: REPOS * (SRC_DIRS * SRC_FILES + NOTES_PER_REPO + 1),
        notes: REPOS * NOTES_PER_REPO,
        skipped_files: REPOS * (NODE_MODULES_FILES + TARGET_FILES),
        build: started.elapsed(),
    }
}

/// The shared tree. It lives until the test binary exits.
pub fn large() -> &'static Tree {
    static TREE: OnceLock<Tree> = OnceLock::new();
    TREE.get_or_init(build)
}

/// The median of `n` timed runs of `f`.
pub fn median(n: usize, mut f: impl FnMut()) -> Duration {
    let mut times: Vec<Duration> = (0..n)
        .map(|_| {
            let t = Instant::now();
            f();
            t.elapsed()
        })
        .collect();
    times.sort();
    times[n / 2]
}
