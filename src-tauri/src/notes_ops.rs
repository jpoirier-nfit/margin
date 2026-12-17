//! Note writes: creates folders and note files (`.md`, `.txt`) and saves edits to those same file
//! types. Everything stays inside the chosen root. File-tree operations are in `file_ops.rs`.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::UNIX_EPOCH,
};

const NOTE_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];
const MAX_NOTE_BYTES: usize = 5 * 1024 * 1024;
const MAX_NAME_LEN: usize = 200;

pub fn is_note_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| NOTE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// A single path component: no separators, no dot-names, nothing hidden, no control characters.
pub(crate) fn validate_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Give it a name.".into());
    }
    if name.len() > MAX_NAME_LEN {
        return Err("That name is too long.".into());
    }
    if name.contains(['/', '\\', '\0', ':']) {
        return Err("Names can't contain / \\ or :".into());
    }
    if name.starts_with('.') {
        return Err("Names can't start with a dot.".into());
    }
    if name.chars().any(char::is_control) {
        return Err("Names can't contain control characters such as a line break.".into());
    }
    Ok(name)
}

/// Canonical `dir`, required to be an existing directory inside canonical `root`.
pub(crate) fn dir_inside_root(root: &str, dir: &str) -> Result<PathBuf, String> {
    let root = fs::canonicalize(root).map_err(|e| format!("{root}: {e}"))?;
    let dir = fs::canonicalize(dir).map_err(|e| format!("{dir}: {e}"))?;
    if !dir.starts_with(&root) {
        return Err("That folder is outside the root.".into());
    }
    if !dir.is_dir() {
        return Err("That is not a folder.".into());
    }
    Ok(dir)
}

pub fn create_folder(root: &str, parent: &str, name: &str) -> Result<String, String> {
    let name = validate_name(name)?;
    let target = dir_inside_root(root, parent)?.join(name);
    fs::create_dir(&target).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => format!("\"{name}\" already exists."),
        _ => format!("{name}: {e}"),
    })?;
    Ok(target.to_string_lossy().into_owned())
}

/// Creates an empty note. A name without a note extension gets `.md`.
pub fn create_note(root: &str, parent: &str, name: &str) -> Result<String, String> {
    let name = validate_name(name)?;
    let file_name = if is_note_path(Path::new(name)) {
        name.to_string()
    } else {
        format!("{name}.md")
    };
    let target = dir_inside_root(root, parent)?.join(&file_name);
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => format!("\"{file_name}\" already exists."),
            _ => format!("{file_name}: {e}"),
        })?;
    Ok(target.to_string_lossy().into_owned())
}

fn mtime_secs(path: &Path) -> Result<f64, String> {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map_err(|e| format!("{}: {e}", path.display()))?
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .map_err(|e| e.to_string())
}

/// Saves a note and returns its new modification time.
/// With `expected_mtime`, refuses to overwrite a file that changed on disk since it was loaded,
/// unless `force` is set. The write goes to a temporary file that is renamed over the note.
pub fn save_note(
    root: &str,
    path: &str,
    content: &str,
    expected_mtime: Option<f64>,
    force: bool,
) -> Result<f64, String> {
    if content.len() > MAX_NOTE_BYTES {
        return Err("That note is too large to save.".into());
    }
    let target = fs::canonicalize(path).map_err(|e| format!("{path}: {e}"))?;
    let parent = target.parent().ok_or("No parent folder.")?;
    dir_inside_root(root, &parent.to_string_lossy())?;
    if !is_note_path(&target) {
        return Err("Only .md and .txt notes can be edited.".into());
    }
    let meta = fs::metadata(&target).map_err(|e| format!("{path}: {e}"))?;
    if !meta.is_file() {
        return Err("That is not a file.".into());
    }
    if fs::read(&target).is_ok_and(|b| std::str::from_utf8(&b).is_err()) {
        return Err("This note is not UTF-8 text, so Margin will not rewrite it.".into());
    }
    if let (Some(expected), false) = (expected_mtime, force)
        && (mtime_secs(&target)? - expected).abs() > 0.001
    {
        return Err("CHANGED_ON_DISK".into());
    }

    let (tmp, mut f) = create_temp(parent).map_err(|e| format!("{path}: {e}"))?;
    let result = (|| -> std::io::Result<()> {
        f.write_all(content.as_bytes())?;
        f.sync_all()?;
        fs::set_permissions(&tmp, meta.permissions())?;
        fs::rename(&tmp, &target)
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(format!("{path}: {e}"));
    }
    mtime_secs(&target)
}

/// A new temporary file in `dir` that no other save, in this process or another, is using.
fn create_temp(dir: &Path) -> std::io::Result<(PathBuf, fs::File)> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut last = None;
    for _ in 0..100 {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let tmp = dir.join(format!(".margin-save-{}-{n}.tmp", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(f) => return Ok((tmp, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("no free temporary name")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn s(p: &Path) -> &str {
        p.to_str().unwrap()
    }

    #[test]
    fn create_folder_makes_a_folder_and_refuses_duplicates() {
        let d = tempdir().unwrap();
        let made = create_folder(s(d.path()), s(d.path()), "ideas").unwrap();
        assert!(Path::new(&made).is_dir());
        let err = create_folder(s(d.path()), s(d.path()), "ideas").unwrap_err();
        assert!(err.contains("already exists"));
    }

    #[test]
    fn create_note_adds_md_to_a_bare_name_and_keeps_note_extensions() {
        let d = tempdir().unwrap();
        let a = create_note(s(d.path()), s(d.path()), "todo").unwrap();
        let b = create_note(s(d.path()), s(d.path()), "log.txt").unwrap();
        assert!(a.ends_with("todo.md") && b.ends_with("log.txt"));
        assert_eq!(fs::read_to_string(a).unwrap(), "");
    }

    #[test]
    fn create_note_never_overwrites_an_existing_file() {
        let d = tempdir().unwrap();
        fs::write(d.path().join("keep.md"), "precious").unwrap();
        assert!(create_note(s(d.path()), s(d.path()), "keep.md").is_err());
        assert_eq!(fs::read_to_string(d.path().join("keep.md")).unwrap(), "precious");
    }

    #[test]
    fn names_with_separators_dots_or_nothing_are_rejected() {
        let d = tempdir().unwrap();
        for bad in ["", "  ", "a/b", "..", "../x", ".hidden", "a\\b", "x:y", "two\nlines", "tab\there", "bell\u{7}", &"n".repeat(300)] {
            assert!(create_note(s(d.path()), s(d.path()), bad).is_err(), "{bad:?}");
            assert!(create_folder(s(d.path()), s(d.path()), bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn creating_outside_the_root_is_refused() {
        let root = tempdir().unwrap();
        let other = tempdir().unwrap();
        assert!(create_note(s(root.path()), s(other.path()), "x").is_err());
        assert!(!other.path().join("x.md").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_that_leaves_the_root_cannot_be_written_through() {
        let root = tempdir().unwrap();
        let outside = tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("escape")).unwrap();
        let link = root.path().join("escape");
        assert!(create_note(s(root.path()), s(&link), "x").is_err());
        assert!(create_folder(s(root.path()), s(&link), "x").is_err());
        fs::write(outside.path().join("n.md"), "old").unwrap();
        assert!(save_note(s(root.path()), s(&link.join("n.md")), "new", None, true).is_err());
        assert_eq!(fs::read_to_string(outside.path().join("n.md")).unwrap(), "old");
    }

    #[test]
    fn save_note_writes_content_and_returns_the_new_mtime() {
        let d = tempdir().unwrap();
        let p = create_note(s(d.path()), s(d.path()), "n").unwrap();
        let mtime = save_note(s(d.path()), &p, "hello\nworld", None, false).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "hello\nworld");
        assert!(mtime > 0.0);
        let leftovers: Vec<_> = fs::read_dir(d.path()).unwrap().filter_map(Result::ok).collect();
        assert_eq!(leftovers.len(), 1, "no temp files left behind");
    }

    #[test]
    fn save_note_only_accepts_note_file_types() {
        let d = tempdir().unwrap();
        let code = d.path().join("main.rs");
        fs::write(&code, "fn main() {}").unwrap();
        let err = save_note(s(d.path()), s(&code), "x", None, true).unwrap_err();
        assert!(err.contains("Only .md and .txt"));
        assert_eq!(fs::read_to_string(&code).unwrap(), "fn main() {}");
    }

    #[test]
    fn save_note_detects_a_change_on_disk_unless_forced() {
        let d = tempdir().unwrap();
        let p = create_note(s(d.path()), s(d.path()), "n").unwrap();
        let loaded = save_note(s(d.path()), &p, "mine", None, false).unwrap();
        fs::write(&p, "someone else").unwrap();
        // Another writer's save, dated well after the load: no dependence on the clock moving between calls.
        let later = std::time::UNIX_EPOCH + std::time::Duration::from_secs_f64(loaded + 10.0);
        fs::File::options().write(true).open(&p).unwrap().set_modified(later).unwrap();
        assert_eq!(save_note(s(d.path()), &p, "x", Some(loaded), false).unwrap_err(), "CHANGED_ON_DISK");
        assert_eq!(fs::read_to_string(&p).unwrap(), "someone else");
        save_note(s(d.path()), &p, "forced", Some(loaded), true).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "forced");
    }

    #[test]
    fn concurrent_saves_all_succeed_and_leave_no_temp_files() {
        let d = tempdir().unwrap();
        let p = create_note(s(d.path()), s(d.path()), "n").unwrap();
        let root = s(d.path()).to_string();
        let results: Vec<_> = (0..8)
            .map(|i| {
                let (root, p) = (root.clone(), p.clone());
                std::thread::spawn(move || save_note(&root, &p, &format!("v{i}"), None, true))
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect();
        assert!(results.iter().all(Result::is_ok), "{results:?}");
        let names: Vec<_> = fs::read_dir(d.path()).unwrap().filter_map(Result::ok).map(|e| e.file_name()).collect();
        assert_eq!(names, ["n.md"]);
    }

    #[test]
    fn a_leftover_temp_file_does_not_block_saving() {
        let d = tempdir().unwrap();
        let p = create_note(s(d.path()), s(d.path()), "n").unwrap();
        for n in 0..4 {
            fs::write(d.path().join(format!(".margin-save-{}-{n}.tmp", std::process::id())), "stale").unwrap();
        }
        fs::write(d.path().join(format!(".margin-save-{}.tmp", std::process::id())), "stale").unwrap();
        save_note(s(d.path()), &p, "fresh", None, true).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "fresh");
    }

    #[test]
    fn save_note_never_rewrites_a_note_that_is_not_utf8() {
        let d = tempdir().unwrap();
        let p = d.path().join("latin1.md");
        fs::write(&p, b"caf\xe9\n").unwrap();
        let err = save_note(s(d.path()), s(&p), "caf\u{fffd}\nmore", None, true).unwrap_err();
        assert!(err.contains("not UTF-8"), "{err}");
        assert_eq!(fs::read(&p).unwrap(), b"caf\xe9\n");
    }

    #[test]
    fn save_note_refuses_a_missing_file_and_oversized_content() {
        let d = tempdir().unwrap();
        assert!(save_note(s(d.path()), s(&d.path().join("gone.md")), "x", None, true).is_err());
        let p = create_note(s(d.path()), s(d.path()), "n").unwrap();
        assert!(save_note(s(d.path()), &p, &"x".repeat(MAX_NOTE_BYTES + 1), None, true).is_err());
    }
}
