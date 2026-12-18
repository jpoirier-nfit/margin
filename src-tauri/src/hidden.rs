//! Display filter for system junk files (`.DS_Store`, swap files, caches, ...). It only decides
//! what the lists omit or dim; nothing here touches the disk.
//!
//! A pattern is a simple glob over one path segment: `*` any run of characters, `?` one
//! character, a trailing `/` restricts it to directories. A path is hidden when its file name or
//! any directory segment below the root matches. Matching ignores case.

use serde::Deserialize;
use std::sync::{Arc, OnceLock, RwLock};

pub struct Category {
    pub id: &'static str,
    pub patterns: &'static [&'static str],
    pub default_on: bool,
}

pub const CATEGORIES: &[Category] = &[
    Category {
        id: "macos",
        patterns: &[
            ".DS_Store", "._*", ".Spotlight-V100", ".Trashes", ".fseventsd", ".TemporaryItems", ".AppleDouble",
            "Icon\r", ".localized",
        ],
        default_on: true,
    },
    Category { id: "windows", patterns: &["Thumbs.db", "desktop.ini"], default_on: true },
    Category {
        id: "swap",
        patterns: &["*.swp", "*.swo", "*~", ".#*", "*.tmp", "*.bak", ".margin-save-*"],
        default_on: true,
    },
    Category {
        id: "caches",
        patterns: &["__pycache__", "*.pyc", ".pytest_cache", ".mypy_cache"],
        default_on: true,
    },
    Category { id: "logs", patterns: &["*.log", "*.lock"], default_on: false },
];

/// What the frontend sends: the enabled category ids and the custom glob lines.
#[derive(Deserialize, Debug, Clone, Default)]
pub struct Spec {
    pub categories: Vec<String>,
    pub custom: Vec<String>,
}

impl Spec {
    pub fn defaults() -> Self {
        Spec {
            categories: CATEGORIES.iter().filter(|c| c.default_on).map(|c| c.id.to_string()).collect(),
            custom: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
enum Shape {
    Exact(String),
    /// `abc*`
    Prefix(String),
    /// `*abc`
    Suffix(String),
    /// Anything else with `*` or `?`.
    Glob(Vec<char>),
}

#[derive(Debug, Clone)]
struct Rule {
    shape: Shape,
    dirs_only: bool,
}

/// A compiled set of patterns.
#[derive(Debug, Clone, Default)]
pub struct Matcher {
    rules: Vec<Rule>,
}

fn compile(line: &str) -> Option<Rule> {
    let (body, dirs_only) = match line.strip_suffix('/') {
        Some(b) => (b, true),
        None => (line, false),
    };
    // A body of only `*` and `?` matches every name of its length or longer, so it would hide nearly everything.
    if body.is_empty() || body.contains('/') || body.chars().all(|c| c == '*' || c == '?') {
        return None;
    }
    let body = body.to_lowercase();
    let stars = body.matches('*').count();
    let shape = if stars == 0 && !body.contains('?') {
        Shape::Exact(body)
    } else if body.contains('?') || stars > 1 || !(body.starts_with('*') || body.ends_with('*')) {
        Shape::Glob(body.chars().collect())
    } else if let Some(rest) = body.strip_prefix('*') {
        Shape::Suffix(rest.to_string())
    } else {
        Shape::Prefix(body.trim_end_matches('*').to_string())
    };
    Some(Rule { shape, dirs_only })
}

fn glob_match(pattern: &[char], text: &[char]) -> bool {
    let (mut p, mut t) = (0, 0);
    let mut backtrack: Option<(usize, usize)> = None;
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            backtrack = Some((p, t));
            p += 1;
        } else if let Some((bp, bt)) = backtrack {
            p = bp + 1;
            t = bt + 1;
            backtrack = Some((bp, bt + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|&c| c == '*')
}

impl Rule {
    fn matches(&self, segment: &str, is_dir: bool) -> bool {
        if self.dirs_only && !is_dir {
            return false;
        }
        // Patterns are lowercased in full (not only ASCII) when compiled; a name is folded the same way.
        let folded;
        let seg = if segment.is_ascii() {
            segment.as_bytes()
        } else {
            folded = segment.to_lowercase();
            folded.as_bytes()
        };
        match &self.shape {
            Shape::Exact(s) => seg.eq_ignore_ascii_case(s.as_bytes()),
            Shape::Prefix(s) => seg.len() >= s.len() && seg[..s.len()].eq_ignore_ascii_case(s.as_bytes()),
            Shape::Suffix(s) => seg.len() >= s.len() && seg[seg.len() - s.len()..].eq_ignore_ascii_case(s.as_bytes()),
            Shape::Glob(p) => {
                let text: Vec<char> = segment.to_lowercase().chars().collect();
                glob_match(p, &text)
            }
        }
    }
}

impl Matcher {
    /// Matches nothing.
    #[cfg(test)]
    pub fn none() -> Self {
        Matcher::default()
    }

    /// Enabled categories plus the valid custom lines. Unknown category ids and blank or
    /// unusable custom lines are ignored.
    pub fn from_spec(spec: &Spec) -> Self {
        let from_categories = CATEGORIES
            .iter()
            .filter(|c| spec.categories.iter().any(|id| id == c.id))
            .flat_map(|c| c.patterns.iter().copied());
        let rules = from_categories
            .chain(spec.custom.iter().map(|l| l.trim()))
            .filter_map(compile)
            .collect();
        Matcher { rules }
    }

    pub fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }

    /// Is a file or folder called `name` hidden, ignoring where it sits?
    pub fn is_hidden_name(&self, name: &str, is_dir: bool) -> bool {
        self.rules.iter().any(|r| r.matches(name, is_dir))
    }

    /// Is the path hidden? `rel` is relative to the root and `/`-separated; every segment but the
    /// last is a directory.
    pub fn is_hidden_rel(&self, rel: &str, is_dir: bool) -> bool {
        if self.rules.is_empty() {
            return false;
        }
        let mut segments = rel.split('/').filter(|s| !s.is_empty()).peekable();
        while let Some(seg) = segments.next() {
            let dir = is_dir || segments.peek().is_some();
            if self.is_hidden_name(seg, dir) {
                return true;
            }
        }
        false
    }
}

fn slot() -> &'static RwLock<Arc<Matcher>> {
    static CURRENT: OnceLock<RwLock<Arc<Matcher>>> = OnceLock::new();
    CURRENT.get_or_init(|| RwLock::new(Arc::new(Matcher::from_spec(&Spec::defaults()))))
}

/// The matcher the app is using right now: the defaults until the frontend sends its settings.
pub fn current() -> Arc<Matcher> {
    slot().read().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn set_current(spec: &Spec) {
    *slot().write().unwrap_or_else(|e| e.into_inner()) = Arc::new(Matcher::from_spec(spec));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn only(category: &str) -> Matcher {
        Matcher::from_spec(&Spec { categories: vec![category.to_string()], custom: vec![] })
    }

    fn custom(lines: &[&str]) -> Matcher {
        Matcher::from_spec(&Spec { categories: vec![], custom: lines.iter().map(|s| s.to_string()).collect() })
    }

    fn hides(m: &Matcher, names: &[&str]) {
        for n in names {
            assert!(m.is_hidden_rel(n, false), "{n} should be hidden");
        }
    }

    fn shows(m: &Matcher, names: &[&str]) {
        for n in names {
            assert!(!m.is_hidden_rel(n, false), "{n} should be shown");
        }
    }

    #[test]
    fn macos_category_matches_its_files_and_not_look_alikes() {
        let m = only("macos");
        hides(&m, &[".DS_Store", "sub/.DS_Store", "._photo.jpg", ".Spotlight-V100/x", ".Trashes", ".fseventsd/log",
            ".TemporaryItems", ".AppleDouble", "Icon\r", ".localized"]);
        shows(&m, &["ds_store.md", "DS_Store", "my.DS_Store.txt", "Icon", "notes.md", "a._b"]);
    }

    #[test]
    fn windows_category_matches_its_files_and_not_look_alikes() {
        let m = only("windows");
        hides(&m, &["Thumbs.db", "a/desktop.ini", "THUMBS.DB"]);
        shows(&m, &["thumbs.db.md", "desktop.ini.txt", "mythumbs.db"]);
    }

    #[test]
    fn swap_category_matches_editor_leftovers_and_not_look_alikes() {
        let m = only("swap");
        hides(&m, &["a.swp", "a.swo", "notes.md~", ".#lock", "x.tmp", "x.bak", ".margin-save-123.tmp"]);
        shows(&m, &["a.swp.md", "tmp", "bak.txt", "file.tmpl", "a#b", "margin-save.md"]);
    }

    #[test]
    fn caches_category_matches_python_caches_and_not_look_alikes() {
        let m = only("caches");
        hides(&m, &["__pycache__", "a.pyc", ".pytest_cache", ".mypy_cache", "pkg/mod.pyc"]);
        shows(&m, &["file.pyc.txt", "pycache", "a.py", "__pycache__.md"]);
    }

    #[test]
    fn logs_category_matches_logs_and_locks() {
        let m = only("logs");
        hides(&m, &["run.log", "Cargo.lock", "package.lock"]);
        shows(&m, &["log.md", "lockfile", "a.log.txt"]);
    }

    #[test]
    fn defaults_hide_junk_but_not_logs() {
        let m = Matcher::from_spec(&Spec::defaults());
        hides(&m, &[".DS_Store", "Thumbs.db", "x.swp", "a.pyc"]);
        shows(&m, &["run.log", "Cargo.lock", "README.md"]);
    }

    #[test]
    fn unknown_category_ids_are_ignored() {
        assert!(only("nonsense").is_empty());
    }

    #[test]
    fn directory_segments_hide_everything_below_them() {
        let m = only("caches");
        assert!(m.is_hidden_rel("__pycache__/x.py", false));
        assert!(m.is_hidden_rel("a/b/__pycache__/deep/x.py", false));
        assert!(m.is_hidden_rel("a/__pycache__", true));
        assert!(!m.is_hidden_rel("a/pycache/x.py", false));
    }

    #[test]
    fn custom_globs_support_star_question_and_trailing_slash() {
        let m = custom(&["*.orig", "draft?.txt", "build*out", "scratch/"]);
        hides(&m, &["a.orig", "draft1.txt", "buildxyzout", "a/BUILD-out"]);
        shows(&m, &["draft12.txt", "draft.txt", "a.orig.md"]);
        assert!(m.is_hidden_rel("scratch/notes.md", false));
        assert!(m.is_hidden_rel("scratch", true));
        assert!(!m.is_hidden_rel("scratch", false), "a trailing slash only matches directories");
    }

    #[test]
    fn invalid_or_empty_custom_lines_are_ignored() {
        let m = custom(&["", "   ", "/", "*", "**", "a/b", "  keep.me  "]);
        shows(&m, &["anything", "a/b", "x"]);
        assert!(m.is_hidden_rel("keep.me", false), "lines are trimmed");
        assert!(custom(&["", "*", "/"]).is_empty());
    }

    #[test]
    fn lines_of_only_wildcards_are_ignored() {
        let m = custom(&["?", "?*", "*?", "??", "*?*", "?/", "*?/"]);
        assert!(m.is_empty());
        shows(&m, &["a", "ab", "notes.md", ".DS_Store"]);
        assert!(!m.is_hidden_rel("src", true));
        hides(&custom(&["?.md"]), &["a.md"]);
    }

    #[test]
    fn matching_is_case_insensitive() {
        hides(&custom(&["*.ORIG"]), &["a.orig"]);
        hides(&only("macos"), &[".ds_store"]);
        hides(&custom(&["R\u{c9}SUM\u{c9}.txt", "\u{c9}T\u{c9}*", "*.\u{c9}X", "draft-\u{c9}?.md"]), &[
            "r\u{e9}sum\u{e9}.TXT",
            "\u{e9}t\u{e9} notes.md",
            "a.\u{e9}x",
            "DRAFT-\u{e9}1.md",
        ]);
        shows(&custom(&["\u{c9}T\u{c9}*"]), &["ete.md"]);
    }
}
