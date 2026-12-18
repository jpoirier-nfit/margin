//! Read-only filesystem queries. Nothing in this module writes to a reviewed tree.

use crate::hidden::Matcher;
use ignore::WalkBuilder;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Read,
    ops::ControlFlow,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    /// Seconds since the Unix epoch.
    pub mtime: f64,
    /// `new`, `modified` or `deleted` when the file is in a git repo and differs from HEAD.
    pub git: Option<String>,
    /// Matches a hide-system-files pattern. Only set where the entry is shown anyway (the tree,
    /// or a list the user revealed).
    pub hidden: bool,
}

/// Files for a list, plus how many the hide filter held back.
#[derive(Serialize, Debug)]
pub struct Recent {
    pub files: Vec<Entry>,
    pub hidden: usize,
}

#[derive(Serialize, Debug)]
pub struct TextFile {
    pub content: String,
    pub truncated: bool,
    pub size: u64,
    pub binary: bool,
    /// The bytes are not valid UTF-8, so `content` has replacement characters in it.
    pub lossy: bool,
    /// The file's modification time when it was read, in milliseconds since the Unix epoch; 0 when unknown.
    pub mtime_ms: u64,
}

fn entry_from(path: &Path, md: &fs::Metadata) -> Entry {
    let mtime = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    Entry {
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        is_dir: md.is_dir(),
        size: if md.is_dir() { 0 } else { md.len() },
        mtime,
        git: None,
        hidden: false,
    }
}

pub(crate) fn walker(root: &Path, respect_ignore: bool) -> WalkBuilder {
    let mut b = WalkBuilder::new(root);
    b.hidden(false)
        .git_ignore(respect_ignore)
        .git_global(respect_ignore)
        .git_exclude(respect_ignore)
        .ignore(respect_ignore)
        .parents(respect_ignore)
        .require_git(false)
        .filter_entry(|e| e.file_name() != ".git");
    b
}

/// Expands a leading `~` or `~/` to `home`; anything else, including `~user`, is unchanged.
pub fn expand_tilde_with(path: &str, home: &str) -> String {
    if home.is_empty() {
        return path.to_string();
    }
    match path {
        "~" => home.to_string(),
        _ => path
            .strip_prefix("~/")
            .map_or_else(|| path.to_string(), |rest| format!("{}/{rest}", home.trim_end_matches('/'))),
    }
}

/// The home folder, canonical, so the UI can show paths under it in `~` form. None when HOME is unset,
/// relative or missing.
pub fn home_dir() -> Option<String> {
    home_dir_from(&std::env::var("HOME").unwrap_or_default())
}

fn home_dir_from(home: &str) -> Option<String> {
    if !home.starts_with('/') {
        return None;
    }
    fs::canonicalize(home).ok().map(|p| p.to_string_lossy().into_owned())
}

pub fn canonicalize(path: &str) -> Result<String, String> {
    let expanded = expand_tilde_with(path, &std::env::var("HOME").unwrap_or_default());
    fs::canonicalize(&expanded)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| format!("{expanded}: {e}"))
}

pub fn stat(path: &str) -> Result<Entry, String> {
    let md = fs::metadata(path).map_err(|e| format!("{path}: {e}"))?;
    Ok(entry_from(Path::new(path), &md))
}

/// Entries that match `hide` are kept and flagged `hidden`, so the tree can dim them.
pub fn list_dir(path: &str, respect_ignore: bool, hide: &Matcher) -> Result<Vec<Entry>, String> {
    let dir = Path::new(path);
    if !dir.is_dir() {
        return Err(format!("{path}: not a directory"));
    }
    let mut entries: Vec<Entry> = walker(dir, respect_ignore)
        .max_depth(Some(1))
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.depth() > 0)
        .filter_map(|e| fs::metadata(e.path()).ok().map(|md| entry_from(e.path(), &md)))
        .map(|mut e| {
            e.hidden = hide.is_hidden_name(&e.name, e.is_dir);
            e
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

/// Files under `root` modified at or after `since` (epoch seconds; 0 = no cutoff), newest first.
/// `limit == 0` returns every file. The `git` field is left empty: callers overlay `git_status`.
/// Files matching `hide` are counted in `hidden` and left out, or kept and flagged when `reveal`.
/// The cutoff runs first, so the count covers the same window as the list.
pub fn recent_files(
    root: &str,
    limit: usize,
    respect_ignore: bool,
    since: f64,
    hide: &Matcher,
    reveal: bool,
) -> Result<Recent, String> {
    let mut files = Vec::new();
    let hidden = walk_files(root, respect_ignore, since, hide, reveal, |e| {
        files.extend(e);
        ControlFlow::Continue(())
    })?;
    files.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    if limit > 0 {
        files.truncate(limit);
    }
    Ok(Recent { files, hidden })
}

/// The walk behind `recent_files`: calls `visit` for every entry the walk meets, in walk order,
/// until `visit` breaks: `Some` for a listed file, `None` for anything else (a folder, a hidden or
/// older file, an entry that cannot be read). Returns how many files the hide filter matched.
/// Symlinks are not followed, and `.git` and `node_modules` folders are never entered.
pub fn walk_files(
    root: &str,
    respect_ignore: bool,
    since: f64,
    hide: &Matcher,
    reveal: bool,
    mut visit: impl FnMut(Option<Entry>) -> ControlFlow<()>,
) -> Result<usize, String> {
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("{root}: not a directory"));
    }
    let mut hidden = 0;
    let entries = walker(root_path, respect_ignore)
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build();
    for e in entries {
        let listed = e.ok().filter(|e| e.file_type().is_some_and(|t| t.is_file())).and_then(|e| {
            let md = e.metadata().ok()?;
            let mut entry = entry_from(e.path(), &md);
            if entry.mtime < since {
                return None;
            }
            if !hide.is_empty() {
                let rel = e.path().strip_prefix(root_path).ok()?;
                if hide.is_hidden_rel(&rel.to_string_lossy(), false) {
                    hidden += 1;
                    if !reveal {
                        return None;
                    }
                    entry.hidden = true;
                }
            }
            Some(entry)
        });
        if visit(listed).is_break() {
            break;
        }
    }
    Ok(hidden)
}

/// Parses `git status --porcelain=v1 -z` output into absolute path -> status, leaving out untracked
/// files `hide` matches. A tracked or staged change is always kept: the filter is for junk git does not
/// know about, not for real changes.
fn parse_porcelain(top: &str, raw: &str, hide: &Matcher) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut parts = raw.split('\0');
    while let Some(part) = parts.next() {
        if part.len() < 4 {
            continue;
        }
        let (xy, path) = (&part[..2], &part[3..]);
        if xy.contains('R') || xy.contains('C') {
            parts.next(); // original path of a rename or copy
        }
        let status = if xy == "??" || xy.contains('A') {
            "new"
        } else if xy.contains('D') {
            "deleted"
        } else {
            "modified"
        };
        if xy == "??" && hide.is_hidden_rel(path, false) {
            continue;
        }
        let abs: PathBuf = Path::new(top).join(path);
        map.insert(abs.to_string_lossy().into_owned(), status.to_string());
    }
    map
}

/// Absolute path -> status for the repository holding `root`. Untracked files `hide` matches are left out.
pub fn git_status(root: &str, hide: &Matcher) -> HashMap<String, String> {
    let git = crate::git_ops::Git::new(root);
    let Ok(top) = git.run(&["rev-parse", "--show-toplevel"]) else {
        return HashMap::new();
    };
    let Ok(raw) = git.run(&["status", "--porcelain=v1", "-z", "-uall"]) else {
        return HashMap::new();
    };
    parse_porcelain(top.trim(), &raw, hide)
}

pub fn read_text(path: &str, max_bytes: u64) -> Result<TextFile, String> {
    let md = fs::metadata(path).map_err(|e| format!("{path}: {e}"))?;
    if !md.is_file() {
        return Err("Not a regular file (a socket, pipe or device), so there is nothing to preview.".to_string());
    }
    let file = fs::File::open(path).map_err(|e| format!("{path}: {e}"))?;
    read_text_from(file, md.len(), max_bytes).map_err(|e| format!("{path}: {e}"))
}

/// Reads up to `max_bytes` of an already-open file whose size is `size`.
pub fn read_text_from(file: fs::File, size: u64, max_bytes: u64) -> std::io::Result<TextFile> {
    let mtime_ms = file
        .metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    let mut buf = Vec::new();
    file.take(max_bytes).read_to_end(&mut buf)?;
    let binary = buf.iter().take(8000).any(|&b| b == 0);
    // A multi-byte character cut by `max_bytes` is truncation, not bad encoding.
    let lossy = std::str::from_utf8(&buf).is_err_and(|e| e.error_len().is_some());
    Ok(TextFile {
        content: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&buf).into_owned()
        },
        truncated: size > max_bytes,
        size,
        binary,
        lossy,
        mtime_ms,
    })
}

pub fn read_hex(path: &str, max_bytes: u64) -> Result<String, String> {
    let mut buf = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(max_bytes).read_to_end(&mut buf))
        .map_err(|e| format!("{path}: {e}"))?;
    let mut out = String::new();
    for (i, chunk) in buf.chunks(16).enumerate() {
        let hex: Vec<String> = chunk.iter().map(|b| format!("{b:02x}")).collect();
        let ascii: String = chunk
            .iter()
            .map(|&b| if (0x20..0x7f).contains(&b) { b as char } else { '.' })
            .collect();
        out.push_str(&format!("{:08x}  {:<47}  |{}|\n", i * 16, hex.join(" "), ascii));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs::File, time::Duration};
    use tempfile::tempdir;

    fn touch(path: &Path, age_secs: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "x").unwrap();
        let f = File::options().write(true).open(path).unwrap();
        f.set_modified(std::time::SystemTime::now() - Duration::from_secs(age_secs))
            .unwrap();
    }

    #[test]
    fn list_dir_puts_directories_first_and_sorts_by_name() {
        let d = tempdir().unwrap();
        touch(&d.path().join("b.txt"), 0);
        touch(&d.path().join("A.txt"), 0);
        fs::create_dir(d.path().join("zdir")).unwrap();
        let names: Vec<_> = list_dir(d.path().to_str().unwrap(), true, &Matcher::none())
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, ["zdir", "A.txt", "b.txt"]);
    }

    #[test]
    fn list_dir_hides_gitignored_files_only_when_asked() {
        let d = tempdir().unwrap();
        fs::write(d.path().join(".gitignore"), "secret.log\n").unwrap();
        touch(&d.path().join("secret.log"), 0);
        touch(&d.path().join("keep.txt"), 0);
        let p = d.path().to_str().unwrap();
        let hidden: Vec<_> = list_dir(p, true, &Matcher::none()).unwrap().into_iter().map(|e| e.name).collect();
        let all: Vec<_> = list_dir(p, false, &Matcher::none()).unwrap().into_iter().map(|e| e.name).collect();
        assert!(!hidden.contains(&"secret.log".to_string()));
        assert!(all.contains(&"secret.log".to_string()));
    }

    #[test]
    fn recent_files_orders_newest_first_and_applies_limit() {
        let d = tempdir().unwrap();
        touch(&d.path().join("old.txt"), 3000);
        touch(&d.path().join("sub/mid.txt"), 2000);
        touch(&d.path().join("new.txt"), 10);
        let p = d.path().to_str().unwrap();
        let names: Vec<_> = recent_files(p, 0, true, 0.0, &Matcher::none(), false).unwrap().files.into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["new.txt", "mid.txt", "old.txt"]);
        assert_eq!(recent_files(p, 2, true, 0.0, &Matcher::none(), false).unwrap().files.len(), 2);
    }

    #[test]
    fn recent_files_since_drops_files_older_than_the_cutoff() {
        let d = tempdir().unwrap();
        touch(&d.path().join("old.txt"), 3000);
        touch(&d.path().join("new.txt"), 10);
        let p = d.path().to_str().unwrap();
        let cutoff = UNIX_EPOCH.elapsed().unwrap().as_secs_f64() - 600.0;
        let names: Vec<_> = recent_files(p, 0, true, cutoff, &Matcher::none(), false).unwrap().files.into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["new.txt"]);
        assert!(recent_files(p, 0, true, 0.0, &Matcher::none(), false).unwrap().files.iter().all(|e| e.git.is_none()));
    }

    #[test]
    fn recent_files_skips_git_and_node_modules() {
        let d = tempdir().unwrap();
        touch(&d.path().join(".git/HEAD"), 0);
        touch(&d.path().join("node_modules/x/index.js"), 0);
        touch(&d.path().join("src/main.rs"), 0);
        let names: Vec<_> = recent_files(d.path().to_str().unwrap(), 0, false, 0.0, &Matcher::none(), false)
            .unwrap()
            .files
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, ["main.rs"]);
    }

    fn junk_tree() -> tempfile::TempDir {
        let d = tempdir().unwrap();
        touch(&d.path().join("notes.md"), 10);
        touch(&d.path().join(".DS_Store"), 5);
        touch(&d.path().join("sub/.DS_Store"), 5);
        touch(&d.path().join("pkg/__pycache__/m.pyc"), 5);
        touch(&d.path().join("old/.DS_Store"), 3000);
        d
    }

    #[test]
    fn recent_files_omits_hidden_files_and_counts_those_inside_the_window() {
        let d = junk_tree();
        let hide = Matcher::from_spec(&crate::hidden::Spec::defaults());
        let cutoff = UNIX_EPOCH.elapsed().unwrap().as_secs_f64() - 600.0;
        let r = recent_files(d.path().to_str().unwrap(), 0, false, cutoff, &hide, false).unwrap();
        assert_eq!(r.files.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["notes.md"]);
        assert_eq!(r.hidden, 3, "the old .DS_Store is outside the window and is not counted");
    }

    #[test]
    fn recent_files_reveal_keeps_hidden_files_flagged() {
        let d = junk_tree();
        let hide = Matcher::from_spec(&crate::hidden::Spec::defaults());
        let r = recent_files(d.path().to_str().unwrap(), 0, false, 0.0, &hide, true).unwrap();
        assert_eq!(r.files.len(), 5);
        assert_eq!(r.hidden, 4);
        assert!(r.files.iter().all(|e| e.hidden == (e.name != "notes.md")));
    }

    #[test]
    fn recent_files_limit_applies_after_hiding() {
        let d = junk_tree();
        let hide = Matcher::from_spec(&crate::hidden::Spec::defaults());
        let r = recent_files(d.path().to_str().unwrap(), 1, false, 0.0, &hide, false).unwrap();
        assert_eq!(r.files.len(), 1);
        assert_eq!(r.files[0].name, "notes.md");
    }

    #[test]
    fn list_dir_flags_hidden_entries_without_removing_them() {
        let d = junk_tree();
        let hide = Matcher::from_spec(&crate::hidden::Spec::defaults());
        let entries = list_dir(d.path().to_str().unwrap(), false, &hide).unwrap();
        let flagged: Vec<_> = entries.iter().map(|e| (e.name.as_str(), e.hidden)).collect();
        assert!(flagged.contains(&(".DS_Store", true)));
        assert!(flagged.contains(&("notes.md", false)));
        assert!(flagged.contains(&("pkg", false)));
    }

    #[test]
    fn parse_porcelain_maps_untracked_modified_deleted_and_renames() {
        let raw = "?? new.txt\0 M edit.txt\0 D gone.txt\0R  to.txt\0from.txt\0A  added.txt\0";
        let m = parse_porcelain("/repo", raw, &Matcher::default());
        assert_eq!(m["/repo/new.txt"], "new");
        assert_eq!(m["/repo/edit.txt"], "modified");
        assert_eq!(m["/repo/gone.txt"], "deleted");
        assert_eq!(m["/repo/to.txt"], "modified");
        assert_eq!(m["/repo/added.txt"], "new");
        assert!(!m.contains_key("/repo/from.txt"));
    }

    #[test]
    fn read_text_flags_binary_and_truncation() {
        let d = tempdir().unwrap();
        let text = d.path().join("a.txt");
        fs::write(&text, "hello world").unwrap();
        let t = read_text(text.to_str().unwrap(), 5).unwrap();
        assert_eq!((t.content.as_str(), t.truncated, t.binary), ("hello", true, false));

        let bin = d.path().join("b.bin");
        fs::write(&bin, [1u8, 0, 2]).unwrap();
        let b = read_text(bin.to_str().unwrap(), 100).unwrap();
        assert!(b.binary && b.content.is_empty());
    }

    #[test]
    fn read_text_carries_the_file_s_modification_time_in_milliseconds() {
        let d = tempdir().unwrap();
        let p = d.path().join("t.txt");
        fs::write(&p, "x").unwrap();
        let at = UNIX_EPOCH + Duration::from_millis(1_700_000_000_123);
        File::options().write(true).open(&p).unwrap().set_modified(at).unwrap();
        assert_eq!(read_text(p.to_str().unwrap(), 10).unwrap().mtime_ms, 1_700_000_000_123);
    }

    #[test]
    fn read_text_flags_invalid_utf8_but_not_a_character_cut_by_the_limit() {
        let d = tempdir().unwrap();
        let bad = d.path().join("latin1.txt");
        fs::write(&bad, b"caf\xe9\n").unwrap();
        assert!(read_text(bad.to_str().unwrap(), 100).unwrap().lossy);
        let cut = d.path().join("utf8.txt");
        fs::write(&cut, "caf\u{e9}".as_bytes()).unwrap();
        let t = read_text(cut.to_str().unwrap(), 4).unwrap();
        assert!(t.truncated && !t.lossy);
        assert!(!read_text(cut.to_str().unwrap(), 100).unwrap().lossy);
    }

    #[cfg(unix)]
    #[test]
    fn read_text_explains_that_a_socket_has_nothing_to_preview() {
        let d = tempdir().unwrap();
        let sock = d.path().join("s");
        let _listener = std::os::unix::net::UnixListener::bind(&sock).unwrap();
        let err = read_text(sock.to_str().unwrap(), 100).unwrap_err();
        assert!(err.contains("Not a regular file"), "{err}");
    }

    #[test]
    fn expand_tilde_handles_home_subpaths_and_leaves_other_paths() {
        assert_eq!(expand_tilde_with("~", "/Users/me"), "/Users/me");
        assert_eq!(expand_tilde_with("~/dev/x", "/Users/me"), "/Users/me/dev/x");
        assert_eq!(expand_tilde_with("~/dev", "/Users/me/"), "/Users/me/dev");
        assert_eq!(expand_tilde_with("~other/x", "/Users/me"), "~other/x");
        assert_eq!(expand_tilde_with("/a/~/b", "/Users/me"), "/a/~/b");
        assert_eq!(expand_tilde_with("~/x", ""), "~/x");
    }

    #[test]
    fn home_dir_is_canonical_and_matches_what_a_typed_tilde_opens() {
        let d = tempdir().unwrap();
        let real = d.path().join("real");
        fs::create_dir(&real).unwrap();
        let link = d.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let canon = fs::canonicalize(&real).unwrap().to_string_lossy().into_owned();
        assert_eq!(home_dir_from(link.to_str().unwrap()), Some(canon));
        assert_eq!(home_dir_from(""), None);
        assert_eq!(home_dir_from("relative/home"), None);
        assert_eq!(home_dir_from(d.path().join("missing").to_str().unwrap()), None);
        assert_eq!(home_dir(), canonicalize("~").ok());
    }

    #[test]
    fn read_hex_formats_offset_bytes_and_ascii() {
        let d = tempdir().unwrap();
        let f = d.path().join("h.bin");
        fs::write(&f, b"Hi\x00").unwrap();
        let out = read_hex(f.to_str().unwrap(), 100).unwrap();
        assert!(out.starts_with("00000000  48 69 00"));
        assert!(out.trim_end().ends_with("|Hi.|"));
    }

    /// `isPdfDump` in fileKind.ts matches this prefix before the viewer frames a `.pdf`.
    #[test]
    fn read_hex_of_a_pdf_starts_with_the_signature_the_viewer_checks() {
        let d = tempdir().unwrap();
        let f = d.path().join("a.pdf");
        fs::write(&f, b"%PDF-1.7\n").unwrap();
        assert!(read_hex(f.to_str().unwrap(), 5).unwrap().starts_with("00000000  25 50 44 46 2d"));
    }
}
