//! File-tree operations: move, copy, duplicate, rename, new folder, new file, move to the Trash and
//! put back from the Trash. With `notes_ops.rs` this is one of the two write paths; the Claude
//! bridge reaches neither.
//!
//! Every path stays inside the canonical root (symlinks resolved on the parent, never followed on
//! the item itself), nothing is deleted permanently (an item that would be replaced goes to the
//! Trash), and an operation on several items that fails part way puts the earlier items back.
//! Each operation returns an [`OpRecord`] that says exactly what happened, so the UI can undo it.

use crate::notes_ops;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    ffi::OsStr,
    fs, io,
    path::{Component, Path, PathBuf},
    sync::{LazyLock, Mutex},
};

/// Returned by [`restore_from_trash`] when the original spot is taken and no conflict choice was given.
pub const DESTINATION_EXISTS: &str = "DESTINATION_EXISTS";

/// Folders that are never a root for a write: the disk root, top-level system folders and `/Users`.
/// Home and every folder above it are refused as well (see [`OpenRoots::writable`]).
const SYSTEM_DIRS: [&str; 16] = [
    "/", "/System", "/Library", "/Applications", "/Users", "/Volumes", "/usr", "/bin", "/sbin", "/opt", "/etc",
    "/var", "/tmp", "/private", "/private/etc", "/private/var",
];

/// The folders opened in Margin this session (the watched root and every files pane's root), canonical.
/// Every write command names its root, and the root must be one of these, so a call cannot pick an
/// arbitrary folder to write in.
#[derive(Default)]
pub struct OpenRoots(Mutex<HashSet<PathBuf>>);

/// The roots of this app session.
pub static OPEN_ROOTS: LazyLock<OpenRoots> = LazyLock::new(OpenRoots::default);

impl OpenRoots {
    /// Records `root` as open. Any existing folder can be opened and viewed; [`Self::writable`] decides writes.
    pub fn register(&self, root: &str) -> Result<(), String> {
        let canon = fs::canonicalize(root).map_err(|e| format!("{root}: {e}"))?;
        self.0.lock().unwrap_or_else(|e| e.into_inner()).insert(canon);
        Ok(())
    }

    /// `root` canonical, when it is open and is not home, a folder above home or a system folder.
    pub fn writable(&self, root: &str) -> Result<PathBuf, String> {
        let canon = canonical_root(root)?;
        if !self.0.lock().unwrap_or_else(|e| e.into_inner()).contains(&canon) {
            return Err("That folder is not open in Margin.".into());
        }
        let above_home = home().is_some_and(|h| h.starts_with(&canon));
        let system = SYSTEM_DIRS.iter().any(|d| fs::canonicalize(d).is_ok_and(|c| c == canon) || Path::new(d) == canon);
        if above_home || system {
            return Err("Margin does not change files with your home folder, the disk root or a system folder open as the root. Open a folder inside it.".into());
        }
        Ok(canon)
    }
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Conflict {
    Skip,
    /// Adds " 2", " 3", ... before the extension.
    KeepBoth,
    /// Moves the existing destination to the Trash first.
    Replace,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OpKind {
    Move,
    Copy,
    Rename,
    CreateFolder,
    CreateFile,
    Trash,
    Restore,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Done,
    Skipped,
    KeptBoth,
    Replaced,
}

/// An item that was in the way and went to the Trash.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Replaced {
    pub original: String,
    pub trashed: String,
}

/// One item. `from` is absent for a created item, `to` is absent for a skipped one. For a trashed
/// item `to` is its location in the Trash; for a restored one `from` is.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ItemRecord {
    pub from: Option<String>,
    pub to: Option<String>,
    pub outcome: Outcome,
    pub replaced: Option<Replaced>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct OpRecord {
    pub kind: OpKind,
    pub items: Vec<ItemRecord>,
}

/// Where trashed items go. The system Trash in the app, a temporary folder in tests.
pub trait Bin {
    /// Moves `path` (the item itself, never a symlink's target) to the Trash and returns where it went.
    fn trash(&self, path: &Path) -> Result<PathBuf, String>;
    /// Whether `path` is inside the Trash.
    fn holds(&self, path: &Path) -> bool;
}

/// The macOS Trash, through `NSFileManager trashItemAtURL:resultingItemURL:error:`.
pub struct SystemTrash;

impl Bin for SystemTrash {
    #[cfg(target_os = "macos")]
    fn trash(&self, path: &Path) -> Result<PathBuf, String> {
        use objc2_foundation::{NSFileManager, NSURL};
        objc2::rc::autoreleasepool(|_| {
            let url = NSURL::from_file_path(path).ok_or_else(|| format!("{}: not a valid path", path.display()))?;
            let mut resulting = None;
            NSFileManager::defaultManager()
                .trashItemAtURL_resultingItemURL_error(&url, Some(&mut resulting))
                .map_err(|e| format!("{}: {}", display_name(path), e.localizedDescription()))?;
            resulting
                .and_then(|u| u.to_file_path())
                .ok_or_else(|| format!("{}: the Trash did not say where it went", display_name(path)))
        })
    }

    #[cfg(not(target_os = "macos"))]
    fn trash(&self, _path: &Path) -> Result<PathBuf, String> {
        Err("Moving to the Trash is only supported on macOS.".into())
    }

    fn holds(&self, path: &Path) -> bool {
        path.parent().and_then(|d| fs::canonicalize(d).ok()).is_some_and(|d| {
            d.components().any(|c| c == Component::Normal(".Trash".as_ref()) || c == Component::Normal(".Trashes".as_ref()))
        })
    }
}

pub fn move_items(root: &str, sources: &[String], dest_dir: &str, conflict: Conflict) -> Result<OpRecord, String> {
    transfer(root, sources, dest_dir, conflict, Mode::Move, &SystemTrash)
}

pub fn copy_items(root: &str, sources: &[String], dest_dir: &str, conflict: Conflict) -> Result<OpRecord, String> {
    transfer(root, sources, dest_dir, conflict, Mode::Copy, &SystemTrash)
}

pub fn duplicate(root: &str, path: &str) -> Result<OpRecord, String> {
    duplicate_with(root, path, &SystemTrash)
}

pub fn rename(root: &str, path: &str, new_name: &str) -> Result<OpRecord, String> {
    let root = canonical_root(root)?;
    let src = entry(&root, path)?;
    let name = notes_ops::validate_name(new_name)?;
    let target = src.with_file_name(name);
    if target == src {
        return Ok(record(OpKind::Rename, vec![item(Some(&src), None, Outcome::Skipped, None)]));
    }
    // A case-only change on a case-insensitive volume names the same file, so it cannot be exclusive. A
    // hard link under another name is the same file too, but renaming onto it would do nothing.
    let same_letters = src.file_name().is_some_and(|n| n.to_string_lossy().to_lowercase() == name.to_lowercase());
    let case_change = same_letters
        && fs::symlink_metadata(&target)
            .is_ok_and(|existing| fs::symlink_metadata(&src).is_ok_and(|m| same_file(&m, &existing)));
    let res = if case_change { fs::rename(&src, &target) } else { rename_new(&src, &target) };
    res.map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => format!("\"{name}\" already exists."),
        _ => format!("Could not rename \"{}\": {e}", display_name(&src)),
    })?;
    Ok(record(OpKind::Rename, vec![item(Some(&src), Some(&target), Outcome::Done, None)]))
}

pub fn create_folder(root: &str, parent: &str, name: &str) -> Result<OpRecord, String> {
    let canon = canonical_root(root)?;
    folder_in_root(&canon, parent)?;
    let made = notes_ops::create_folder(root, parent, name)?;
    Ok(record(OpKind::CreateFolder, vec![item(None, Some(Path::new(&made)), Outcome::Done, None)]))
}

/// Creates an empty file and never overwrites. Without `allow_any_type` this is a note
/// (`.md`, `.markdown`, `.txt`; a bare name gets `.md`), exactly as `notes_ops::create_note`, and a
/// name with any other extension is refused.
pub fn create_file(root: &str, parent: &str, name: &str, allow_any_type: bool) -> Result<OpRecord, String> {
    let canon = canonical_root(root)?;
    let dir = folder_in_root(&canon, parent)?;
    if !allow_any_type {
        let name = notes_ops::validate_name(name)?;
        let p = Path::new(name);
        if p.extension().is_some() && !notes_ops::is_note_path(p) {
            return Err(format!("\"{name}\": only .md and .txt unless you enable any file type in Settings."));
        }
    }
    let made = if allow_any_type {
        let name = notes_ops::validate_name(name)?;
        let target = dir.join(name);
        fs::OpenOptions::new().write(true).create_new(true).open(&target).map_err(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => format!("\"{name}\" already exists."),
            _ => format!("{name}: {e}"),
        })?;
        target
    } else {
        PathBuf::from(notes_ops::create_note(root, parent, name)?)
    };
    Ok(record(OpKind::CreateFile, vec![item(None, Some(&made), Outcome::Done, None)]))
}

pub fn trash_items(root: &str, paths: &[String]) -> Result<OpRecord, String> {
    trash_with(root, paths, &SystemTrash)
}

/// Moves an item from the Trash back to `original`. When that spot is taken, `conflict` decides;
/// without one the error is [`DESTINATION_EXISTS`] so the UI can ask.
pub fn restore_from_trash(
    root: &str,
    trashed: &str,
    original: &str,
    conflict: Option<Conflict>,
) -> Result<OpRecord, String> {
    restore_with(root, trashed, original, conflict, &SystemTrash)
}

/// Moves one item to an exact path that must be free. Undo uses it to put a moved or renamed item back.
pub fn move_exact(root: &str, from: &str, to: &str) -> Result<OpRecord, String> {
    move_exact_with(root, from, to, &SystemTrash)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Move,
    Copy,
}

fn transfer(
    root: &str,
    sources: &[String],
    dest_dir: &str,
    conflict: Conflict,
    mode: Mode,
    bin: &dyn Bin,
) -> Result<OpRecord, String> {
    let root = canonical_root(root)?;
    let dest = folder_in_root(&root, dest_dir)?;
    let sources = resolve_all(&root, sources, false)?;
    for src in &sources {
        if is_real_dir(src) && dest.starts_with(src) {
            return Err(format!("\"{}\" cannot go inside itself.", display_name(src)));
        }
    }
    let mut journal = Journal::default();
    let mut items = vec![];
    for src in &sources {
        match place(src, &dest, conflict, mode, bin, &mut journal) {
            Ok(i) => items.push(i),
            Err(e) => return Err(journal.roll_back(e)),
        }
    }
    let kind = if mode == Mode::Move { OpKind::Move } else { OpKind::Copy };
    Ok(record(kind, items))
}

fn duplicate_with(root: &str, path: &str, bin: &dyn Bin) -> Result<OpRecord, String> {
    let root = canonical_root(root)?;
    let src = entry(&root, path)?;
    let dest = src.parent().ok_or("No parent folder.")?.to_path_buf();
    let mut journal = Journal::default();
    let i = place(&src, &dest, Conflict::KeepBoth, Mode::Copy, bin, &mut journal).map_err(|e| journal.roll_back(e))?;
    Ok(record(OpKind::Copy, vec![i]))
}

fn trash_with(root: &str, paths: &[String], bin: &dyn Bin) -> Result<OpRecord, String> {
    let root = canonical_root(root)?;
    // The Trash keeps two items of one name apart, so only overlap matters here.
    let sources = resolve_all(&root, paths, true)?;
    let mut journal = Journal::default();
    let mut items = vec![];
    for src in &sources {
        match bin.trash(src) {
            Ok(t) => {
                items.push(item(Some(src), Some(&t), Outcome::Done, None));
                journal.0.push(Step::Trashed { original: src.clone(), trashed: t });
            }
            Err(e) => return Err(journal.roll_back(format!("Could not move \"{}\" to the Trash: {e}.", display_name(src)))),
        }
    }
    Ok(record(OpKind::Trash, items))
}

fn restore_with(
    root: &str,
    trashed: &str,
    original: &str,
    conflict: Option<Conflict>,
    bin: &dyn Bin,
) -> Result<OpRecord, String> {
    let root = canonical_root(root)?;
    let trashed = PathBuf::from(trashed);
    if fs::symlink_metadata(&trashed).is_err() || !bin.holds(&trashed) {
        return Err(format!("\"{}\" is no longer in the Trash.", display_name(&trashed)));
    }
    let (parent, name) = split_new(original)?;
    kept_or_valid_name(&trashed, name)?;
    let parent = fs::canonicalize(parent).map_err(|_| format!("The folder \"{}\" came from is gone.", display_name(Path::new(original))))?;
    let dir = folder_in_root(&root, &parent.to_string_lossy())?;
    let mut target = dir.join(name);
    guard(&root, &target)?;
    let mut outcome = Outcome::Done;
    let mut replaced = None;
    let mut journal = Journal::default();
    if exists(&target) {
        match conflict {
            None => return Err(DESTINATION_EXISTS.into()),
            Some(Conflict::Skip) => return Ok(record(OpKind::Restore, vec![item(Some(&trashed), None, Outcome::Skipped, None)])),
            Some(Conflict::KeepBoth) => {
                target = free_name(&dir, name, is_real_dir(&trashed));
                outcome = Outcome::KeptBoth;
            }
            Some(Conflict::Replace) => {
                replaced = Some(trash_existing(&target, bin, &mut journal)?);
                outcome = Outcome::Replaced;
            }
        }
    }
    rename_new(&trashed, &target)
        .map_err(|e| journal.roll_back(format!("Could not put back \"{}\": {e}.", display_name(&target))))?;
    Ok(record(OpKind::Restore, vec![item(Some(&trashed), Some(&target), outcome, replaced)]))
}

fn move_exact_with(root: &str, from: &str, to: &str, bin: &dyn Bin) -> Result<OpRecord, String> {
    let root = canonical_root(root)?;
    let src = entry(&root, from)?;
    let (parent, name) = split_new(to)?;
    kept_or_valid_name(&src, name)?;
    let dir = folder_in_root(&root, &parent.to_string_lossy())?;
    let target = dir.join(name);
    guard(&root, &target)?;
    if is_real_dir(&src) && dir.starts_with(&src) {
        return Err(format!("\"{}\" cannot go inside itself.", display_name(&src)));
    }
    if exists(&target) {
        return Err(format!("\"{}\" already exists.", display_name(&target)));
    }
    let mut journal = Journal::default();
    move_entry(&src, &target, bin, &mut journal).map_err(|e| journal.roll_back(e))?;
    Ok(record(OpKind::Move, vec![item(Some(&src), Some(&target), Outcome::Done, None)]))
}

/// Moves or copies one resolved source into `dest`, applying the conflict policy.
fn place(
    src: &Path,
    dest: &Path,
    conflict: Conflict,
    mode: Mode,
    bin: &dyn Bin,
    journal: &mut Journal,
) -> Result<ItemRecord, String> {
    let name = src.file_name().ok_or("No file name.")?;
    let mut target = dest.join(name);
    let mut outcome = Outcome::Done;
    let mut replaced = None;
    if target == src {
        if mode == Mode::Move {
            return Ok(item(Some(src), None, Outcome::Skipped, None));
        }
        target = free_name(dest, name, is_real_dir(src));
        outcome = Outcome::KeptBoth;
    } else if exists(&target) {
        match conflict {
            Conflict::Skip => return Ok(item(Some(src), None, Outcome::Skipped, None)),
            Conflict::KeepBoth => {
                target = free_name(dest, name, is_real_dir(src));
                outcome = Outcome::KeptBoth;
            }
            Conflict::Replace => {
                if src.starts_with(&target) {
                    return Err(format!(
                        "\"{}\" cannot replace \"{}\", which contains it.",
                        display_name(src),
                        display_name(&target)
                    ));
                }
                replaced = Some(trash_existing(&target, bin, journal)?);
                outcome = Outcome::Replaced;
            }
        }
    }
    match mode {
        Mode::Move => move_entry(src, &target, bin, journal)?,
        Mode::Copy => {
            copy_new(src, &target)?;
            journal.0.push(Step::Made(target.clone()));
        }
    }
    Ok(item(Some(src), Some(&target), outcome, replaced))
}

fn trash_existing(target: &Path, bin: &dyn Bin, journal: &mut Journal) -> Result<Replaced, String> {
    let t = bin
        .trash(target)
        .map_err(|e| format!("Could not move the existing \"{}\" to the Trash: {e}.", display_name(target)))?;
    journal.0.push(Step::Trashed { original: target.to_path_buf(), trashed: t.clone() });
    Ok(Replaced { original: lossy(target), trashed: lossy(&t) })
}

/// Renames, or on another disk copies and then trashes the original, but only once the copy succeeded.
fn move_entry(src: &Path, dst: &Path, bin: &dyn Bin, journal: &mut Journal) -> Result<(), String> {
    match rename_new(src, dst) {
        Ok(()) => {
            journal.0.push(Step::Moved { from: src.to_path_buf(), to: dst.to_path_buf() });
            Ok(())
        }
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => copy_then_trash(src, dst, bin, journal),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(format!("\"{}\" already exists.", display_name(dst))),
        Err(e) => Err(format!("Could not move \"{}\": {e}.", display_name(src))),
    }
}

/// Renames `src` to `dst` only while nothing is at `dst`, so an item that appears there after an
/// existence check is never replaced. On macOS this is one `renamex_np(RENAME_EXCL)` call; a volume
/// without exclusive rename gets the checked rename, which leaves that small window open.
fn rename_new(src: &Path, dst: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    match rename_exclusive(src, dst) {
        Err(e) if matches!(e.raw_os_error(), Some(libc::ENOTSUP | libc::EINVAL)) => {}
        done => return done,
    }
    checked_rename(src, dst)
}

#[cfg(target_os = "macos")]
fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let c = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput));
    let (from, to) = (c(src)?, c(dst)?);
    // SAFETY: both are valid NUL-terminated strings that outlive the call.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn checked_rename(src: &Path, dst: &Path) -> io::Result<()> {
    if exists(dst) {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(src, dst)
}

fn copy_then_trash(src: &Path, dst: &Path, bin: &dyn Bin, journal: &mut Journal) -> Result<(), String> {
    copy_new(src, dst)?;
    journal.0.push(Step::Made(dst.to_path_buf()));
    let t = bin
        .trash(src)
        .map_err(|e| format!("Copied \"{}\" but could not move the original to the Trash: {e}.", display_name(src)))?;
    journal.0.push(Step::Trashed { original: src.to_path_buf(), trashed: t });
    Ok(())
}

/// Copies `src` to `dst`, which must not exist. A partial copy is removed, or named in the error when
/// it could not be.
fn copy_new(src: &Path, dst: &Path) -> Result<(), String> {
    if exists(dst) {
        return Err(format!("\"{}\" already exists.", display_name(dst)));
    }
    copy_tree(src, dst).map_err(|e| {
        let left = match remove_own(dst) {
            Ok(()) => String::new(),
            Err(r) => format!(" A partial copy is left at \"{}\" ({r}).", lossy(dst)),
        };
        format!("Could not copy \"{}\": {e}.{left}", display_name(src))
    })
}

/// Recursive copy. Symlinks are copied as links, never followed. A pipe, socket or device is refused:
/// reading a pipe would wait forever for a writer.
fn copy_tree(src: &Path, dst: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(src)?;
    if meta.file_type().is_symlink() {
        std::os::unix::fs::symlink(fs::read_link(src)?, dst)
    } else if meta.is_dir() {
        fs::create_dir(dst)?;
        for e in fs::read_dir(src)? {
            let e = e?;
            copy_tree(&e.path(), &dst.join(e.file_name()))?;
        }
        fs::set_permissions(dst, meta.permissions())
    } else if meta.is_file() {
        fs::copy(src, dst).map(|_| ())
    } else {
        Err(io::Error::other(format!(
            "\"{}\" is a pipe, socket or device, which Margin does not copy",
            display_name(src)
        )))
    }
}

/// Removes something this module just created (a copy), as part of a rollback. Folders the copy made
/// read-only are made writable first so their contents can go.
fn remove_own(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => {
            let _ = make_writable(p);
            fs::remove_dir_all(p)
        }
        Ok(_) => fs::remove_file(p),
        Err(_) => Ok(()),
    }
}

/// Adds owner write and search permission to `p` and every folder below it (links are not followed).
fn make_writable(p: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let m = fs::symlink_metadata(p)?;
    if !m.is_dir() {
        return Ok(());
    }
    fs::set_permissions(p, fs::Permissions::from_mode(m.permissions().mode() | 0o700))?;
    for e in fs::read_dir(p)?.flatten() {
        let _ = make_writable(&e.path());
    }
    Ok(())
}

enum Step {
    Moved { from: PathBuf, to: PathBuf },
    Made(PathBuf),
    Trashed { original: PathBuf, trashed: PathBuf },
}

/// What an operation has done so far, so a failure can put it back.
#[derive(Default)]
struct Journal(Vec<Step>);

impl Journal {
    fn roll_back(self, err: String) -> String {
        let had_steps = !self.0.is_empty();
        let mut failures = vec![];
        for step in self.0.into_iter().rev() {
            let (what, res) = match &step {
                Step::Moved { from, to } => (from, rename_new(to, from)),
                Step::Made(p) => (p, remove_own(p)),
                Step::Trashed { original, trashed } => (original, rename_new(trashed, original)),
            };
            if let Err(e) = res {
                failures.push(format!("{}: {e}", display_name(what)));
            }
        }
        match (had_steps, failures.is_empty()) {
            (false, _) => err,
            (true, true) => format!("{err} The earlier items were put back."),
            (true, false) => format!("{err} Putting the earlier items back also failed: {}.", failures.join("; ")),
        }
    }
}

fn canonical_root(root: &str) -> Result<PathBuf, String> {
    fs::canonicalize(root).map_err(|e| format!("Open folder is unavailable: {e}"))
}

/// An existing folder inside the root (the root itself included), not under `.git`.
fn folder_in_root(root: &Path, dir: &str) -> Result<PathBuf, String> {
    let dir = notes_ops::dir_inside_root(&root.to_string_lossy(), dir)?;
    if under_git(root, &dir) {
        return Err(".git is off limits.".into());
    }
    Ok(dir)
}

/// An existing item, resolved through its canonical parent so a symlink is the link itself.
fn entry(root: &Path, input: &str) -> Result<PathBuf, String> {
    let (parent, name) = split_new(input)?;
    let parent = fs::canonicalize(parent).map_err(|e| format!("{input}: {e}"))?;
    let path = parent.join(name);
    fs::symlink_metadata(&path).map_err(|e| format!("{input}: {e}"))?;
    guard(root, &path)?;
    Ok(path)
}

/// Undo puts an item back under its own name, whatever it is (a moved `.gitignore` comes back as
/// `.gitignore`); a different name must pass the same rules as a rename.
fn kept_or_valid_name(item: &Path, name: &OsStr) -> Result<(), String> {
    if item.file_name() == Some(name) {
        return Ok(());
    }
    notes_ops::validate_name(&name.to_string_lossy()).map(|_| ())
}

/// Splits an absolute path into its parent and a plain last component (no `.` or `..`).
fn split_new(input: &str) -> Result<(&Path, &OsStr), String> {
    let p = Path::new(input);
    if !p.is_absolute() {
        return Err(format!("{input}: not an absolute path"));
    }
    match (p.components().next_back(), p.parent()) {
        (Some(Component::Normal(name)), Some(parent)) => Ok((parent, name)),
        _ => Err(format!("{input}: not a file or folder name")),
    }
}

/// Refuses anything outside the root, the root itself, the home folder, `/` and `.git` in any case.
fn guard(root: &Path, p: &Path) -> Result<(), String> {
    if p == Path::new("/") || home().is_some_and(|h| h == p) {
        return Err("Margin will not change your home folder or the disk root.".into());
    }
    let Ok(rel) = p.strip_prefix(root) else {
        return Err(format!("\"{}\" is outside the open folder.", display_name(p)));
    };
    if rel.as_os_str().is_empty() {
        return Err("The open folder itself cannot be changed.".into());
    }
    if under_git(root, p) {
        return Err(".git is off limits.".into());
    }
    Ok(())
}

fn under_git(root: &Path, p: &Path) -> bool {
    p.strip_prefix(root).is_ok_and(|rel| {
        rel.components().any(|c| matches!(c, Component::Normal(n) if n.eq_ignore_ascii_case(".git")))
    })
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").and_then(|h| fs::canonicalize(h).ok())
}

/// Resolves every source before anything changes, refusing duplicates and nesting, and repeated names
/// unless `same_names_ok`.
fn resolve_all(root: &Path, inputs: &[String], same_names_ok: bool) -> Result<Vec<PathBuf>, String> {
    if inputs.is_empty() {
        return Err("Nothing is selected.".into());
    }
    let paths = inputs.iter().map(|s| entry(root, s)).collect::<Result<Vec<_>, _>>()?;
    for (i, a) in paths.iter().enumerate() {
        for b in &paths[..i] {
            if a.starts_with(b) || b.starts_with(a) {
                return Err(format!("\"{}\" and \"{}\" overlap; select one of them.", display_name(b), display_name(a)));
            }
            let same = a.file_name().zip(b.file_name()).is_some_and(|(x, y)| {
                x.to_string_lossy().to_lowercase() == y.to_string_lossy().to_lowercase()
            });
            if same && !same_names_ok {
                return Err(format!("Two selected items are named \"{}\".", display_name(a)));
            }
        }
    }
    Ok(paths)
}

/// The first free "name 2.ext", "name 3.ext", ... in `dir`. Folders keep dots in their names.
fn free_name(dir: &Path, name: &OsStr, is_dir: bool) -> PathBuf {
    let p = Path::new(name);
    let (stem, ext) = match (is_dir, p.file_stem(), p.extension()) {
        (false, Some(s), Some(e)) => (s.to_string_lossy(), format!(".{}", e.to_string_lossy())),
        _ => (name.to_string_lossy(), String::new()),
    };
    (2..)
        .map(|n| dir.join(format!("{stem} {n}{ext}")))
        .find(|c| !exists(c))
        .expect("an unbounded range always has a free name")
}

fn exists(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok()
}

fn is_real_dir(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.is_dir())
}

fn same_file(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

fn display_name(p: &Path) -> String {
    p.file_name().map_or_else(|| lossy(p), |n| n.to_string_lossy().into_owned())
}

fn lossy(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn item(from: Option<&Path>, to: Option<&Path>, outcome: Outcome, replaced: Option<Replaced>) -> ItemRecord {
    ItemRecord { from: from.map(lossy), to: to.map(lossy), outcome, replaced }
}

fn record(kind: OpKind, items: Vec<ItemRecord>) -> OpRecord {
    OpRecord { kind, items }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tempfile::{TempDir, tempdir};

    /// A Trash in a temporary folder. Fails on any item whose name is in `fail_on`.
    struct FakeBin {
        dir: TempDir,
        fail_on: Vec<&'static str>,
        n: AtomicUsize,
    }

    impl FakeBin {
        fn new() -> Self {
            Self::failing(vec![])
        }
        fn failing(fail_on: Vec<&'static str>) -> Self {
            FakeBin { dir: tempdir().unwrap(), fail_on, n: AtomicUsize::new(0) }
        }
        fn count(&self) -> usize {
            fs::read_dir(self.dir.path()).unwrap().count()
        }
    }

    impl Bin for FakeBin {
        fn trash(&self, path: &Path) -> Result<PathBuf, String> {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if self.fail_on.contains(&name.as_str()) {
                return Err("fake trash refused".into());
            }
            let n = self.n.fetch_add(1, Ordering::Relaxed);
            let to = fs::canonicalize(self.dir.path()).unwrap().join(format!("{n}-{name}"));
            fs::rename(path, &to).map_err(|e| e.to_string())?;
            Ok(to)
        }
        fn holds(&self, path: &Path) -> bool {
            path.starts_with(fs::canonicalize(self.dir.path()).unwrap())
        }
    }

    struct Tree {
        _d: TempDir,
        root: PathBuf,
    }

    impl Tree {
        fn new() -> Self {
            let d = tempdir().unwrap();
            let root = fs::canonicalize(d.path()).unwrap();
            Tree { _d: d, root }
        }
        fn p(&self, rel: &str) -> PathBuf {
            self.root.join(rel)
        }
        fn s(&self, rel: &str) -> String {
            lossy(&self.p(rel))
        }
        fn r(&self) -> String {
            lossy(&self.root)
        }
        fn file(&self, rel: &str, body: &str) {
            let p = self.p(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, body).unwrap();
        }
        fn dir(&self, rel: &str) {
            fs::create_dir_all(self.p(rel)).unwrap();
        }
        fn read(&self, rel: &str) -> String {
            fs::read_to_string(self.p(rel)).unwrap()
        }
        fn has(&self, rel: &str) -> bool {
            exists(&self.p(rel))
        }
    }

    fn mv(t: &Tree, srcs: &[&str], dest: &str, c: Conflict, bin: &FakeBin) -> Result<OpRecord, String> {
        let srcs: Vec<String> = srcs.iter().map(|s| t.s(s)).collect();
        transfer(&t.r(), &srcs, &t.s(dest), c, Mode::Move, bin)
    }

    fn cp(t: &Tree, srcs: &[&str], dest: &str, c: Conflict, bin: &FakeBin) -> Result<OpRecord, String> {
        let srcs: Vec<String> = srcs.iter().map(|s| t.s(s)).collect();
        transfer(&t.r(), &srcs, &t.s(dest), c, Mode::Copy, bin)
    }

    fn chmod(p: &Path, mode: u32) {
        fs::set_permissions(p, fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn move_puts_items_in_the_folder_and_records_each() {
        let t = Tree::new();
        t.file("a.txt", "A");
        t.dir("b");
        t.file("b/inner.md", "I");
        t.dir("dest");
        let rec = mv(&t, &["a.txt", "b"], "dest", Conflict::Skip, &FakeBin::new()).unwrap();
        assert_eq!(rec.kind, OpKind::Move);
        assert_eq!(t.read("dest/a.txt"), "A");
        assert_eq!(t.read("dest/b/inner.md"), "I");
        assert!(!t.has("a.txt") && !t.has("b"));
        assert_eq!(rec.items[0].from.as_deref(), Some(t.s("a.txt").as_str()));
        assert_eq!(rec.items[0].to.as_deref(), Some(t.s("dest/a.txt").as_str()));
        assert!(rec.items.iter().all(|i| i.outcome == Outcome::Done && i.replaced.is_none()));
    }

    #[test]
    fn move_into_the_same_folder_is_skipped() {
        let t = Tree::new();
        t.file("a.txt", "A");
        let rec = mv(&t, &["a.txt"], "", Conflict::Replace, &FakeBin::new()).unwrap();
        assert_eq!(rec.items[0].outcome, Outcome::Skipped);
        assert_eq!(t.read("a.txt"), "A");
    }

    #[test]
    fn a_name_collision_follows_each_conflict_policy() {
        for policy in [Conflict::Skip, Conflict::KeepBoth, Conflict::Replace] {
            let t = Tree::new();
            let bin = FakeBin::new();
            t.file("a.txt", "new");
            t.file("dest/a.txt", "old");
            let rec = mv(&t, &["a.txt"], "dest", policy, &bin).unwrap();
            let i = &rec.items[0];
            match policy {
                Conflict::Skip => {
                    assert_eq!(i.outcome, Outcome::Skipped);
                    assert_eq!(t.read("dest/a.txt"), "old");
                    assert!(t.has("a.txt"));
                }
                Conflict::KeepBoth => {
                    assert_eq!(i.outcome, Outcome::KeptBoth);
                    assert_eq!(t.read("dest/a.txt"), "old");
                    assert_eq!(t.read("dest/a 2.txt"), "new");
                    assert_eq!(i.to.as_deref(), Some(t.s("dest/a 2.txt").as_str()));
                }
                Conflict::Replace => {
                    assert_eq!(i.outcome, Outcome::Replaced);
                    assert_eq!(t.read("dest/a.txt"), "new");
                    let r = i.replaced.as_ref().unwrap();
                    assert_eq!(r.original, t.s("dest/a.txt"));
                    assert_eq!(fs::read_to_string(&r.trashed).unwrap(), "old", "the replaced item is in the Trash");
                }
            }
        }
    }

    #[test]
    fn keep_both_counts_up_and_leaves_folder_names_whole() {
        let t = Tree::new();
        t.file("a.txt", "1");
        t.file("dest/a.txt", "x");
        t.file("dest/a 2.txt", "x");
        t.dir("v1.2");
        t.dir("dest/v1.2");
        mv(&t, &["a.txt", "v1.2"], "dest", Conflict::KeepBoth, &FakeBin::new()).unwrap();
        assert_eq!(t.read("dest/a 3.txt"), "1");
        assert!(t.p("dest/v1.2 2").is_dir());
    }

    #[test]
    fn copy_and_duplicate_leave_the_source_and_never_overwrite() {
        let t = Tree::new();
        let bin = FakeBin::new();
        t.file("a.txt", "A");
        t.file("dir/x.md", "X");
        t.file("dest/a.txt", "old");
        let rec = cp(&t, &["a.txt", "dir"], "dest", Conflict::KeepBoth, &bin).unwrap();
        assert_eq!(rec.kind, OpKind::Copy);
        assert_eq!(t.read("a.txt"), "A");
        assert_eq!(t.read("dest/a.txt"), "old");
        assert_eq!(t.read("dest/a 2.txt"), "A");
        assert_eq!(t.read("dest/dir/x.md"), "X");

        let dup = duplicate_with(&t.r(), &t.s("a.txt"), &bin).unwrap();
        assert_eq!(dup.items[0].to.as_deref(), Some(t.s("a 2.txt").as_str()));
        assert_eq!(dup.items[0].outcome, Outcome::KeptBoth);
        let copy_here = cp(&t, &["a.txt"], "", Conflict::Replace, &bin).unwrap();
        assert_eq!(copy_here.items[0].to.as_deref(), Some(t.s("a 3.txt").as_str()), "copying into its own folder keeps both");
        assert_eq!(t.read("a.txt"), "A");
        assert_eq!(bin.count(), 0);
    }

    #[test]
    fn copy_replace_trashes_the_existing_destination() {
        let t = Tree::new();
        let bin = FakeBin::new();
        t.file("a.txt", "new");
        t.file("dest/a.txt", "old");
        let rec = cp(&t, &["a.txt"], "dest", Conflict::Replace, &bin).unwrap();
        assert_eq!(t.read("dest/a.txt"), "new");
        assert_eq!(t.read("a.txt"), "new");
        assert_eq!(fs::read_to_string(&rec.items[0].replaced.as_ref().unwrap().trashed).unwrap(), "old");
    }

    #[test]
    fn rename_changes_the_name_refuses_taken_and_bad_names_and_allows_a_case_change() {
        let t = Tree::new();
        t.file("a.txt", "A");
        t.file("b.txt", "B");
        let rec = rename(&t.r(), &t.s("a.txt"), "c.txt").unwrap();
        assert_eq!(rec.items[0].to.as_deref(), Some(t.s("c.txt").as_str()));
        assert_eq!(t.read("c.txt"), "A");
        assert!(rename(&t.r(), &t.s("c.txt"), "b.txt").unwrap_err().contains("already exists"));
        for bad in ["", "a/b", "..", ".hidden", "a\\b", "x:y", "nul\0", &"n".repeat(201)] {
            assert!(rename(&t.r(), &t.s("c.txt"), bad).is_err(), "{bad:?}");
        }
        rename(&t.r(), &t.s("c.txt"), "C.txt").unwrap();
        let names: Vec<_> = fs::read_dir(&t.root).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert!(names.contains(&"C.txt".into()), "{names:?}");
    }

    #[test]
    fn unicode_and_spaces_in_names_work_everywhere() {
        let t = Tree::new();
        let bin = FakeBin::new();
        t.file("caf\u{e9} notes \u{1f4dd}.md", "u");
        t.dir("dossier \u{e9}t\u{e9}");
        mv(&t, &["caf\u{e9} notes \u{1f4dd}.md"], "dossier \u{e9}t\u{e9}", Conflict::Skip, &bin).unwrap();
        let moved = "dossier \u{e9}t\u{e9}/caf\u{e9} notes \u{1f4dd}.md";
        assert_eq!(t.read(moved), "u");
        rename(&t.r(), &t.s(moved), "\u{65e5}\u{672c} \u{8a9e}.md").unwrap();
        let made = create_folder(&t.r(), &t.s("dossier \u{e9}t\u{e9}"), "\u{e9}l\u{e8}ve 1").unwrap();
        assert!(Path::new(made.items[0].to.as_ref().unwrap()).is_dir());
    }

    #[test]
    fn deep_trees_move_and_copy_whole() {
        let t = Tree::new();
        let deep: String = (0..40).map(|i| format!("d{i}/")).collect();
        t.file(&format!("{deep}leaf.txt"), "deep");
        t.dir("dest");
        cp(&t, &["d0"], "dest", Conflict::Skip, &FakeBin::new()).unwrap();
        assert_eq!(t.read(&format!("dest/{deep}leaf.txt")), "deep");
        t.dir("dest2");
        mv(&t, &["d0"], "dest2", Conflict::Skip, &FakeBin::new()).unwrap();
        assert_eq!(t.read(&format!("dest2/{deep}leaf.txt")), "deep");
    }

    #[test]
    fn a_folder_cannot_go_into_itself_or_a_descendant() {
        let t = Tree::new();
        t.dir("a/b/c");
        for dest in ["a", "a/b", "a/b/c"] {
            assert!(mv(&t, &["a"], dest, Conflict::KeepBoth, &FakeBin::new()).unwrap_err().contains("inside itself"));
            assert!(cp(&t, &["a"], dest, Conflict::KeepBoth, &FakeBin::new()).unwrap_err().contains("inside itself"));
            assert!(move_exact_with(&t.r(), &t.s("a"), &t.s(&format!("{dest}/x")), &FakeBin::new()).is_err());
        }
        assert!(t.p("a/b/c").is_dir());
    }

    #[test]
    fn replace_refuses_to_trash_a_folder_that_contains_the_source() {
        let t = Tree::new();
        let bin = FakeBin::new();
        t.file("a/a/x.txt", "x");
        let err = mv(&t, &["a/a"], "", Conflict::Replace, &bin).unwrap_err();
        assert!(err.contains("which contains it"), "{err}");
        assert_eq!(t.read("a/a/x.txt"), "x");
        assert_eq!(bin.count(), 0);
    }

    #[test]
    fn the_root_home_slash_and_dot_dot_are_refused() {
        let t = Tree::new();
        t.file("a.txt", "A");
        let bin = FakeBin::new();
        assert!(trash_with(&t.r(), &[t.r()], &bin).unwrap_err().contains("open folder itself"));
        assert!(trash_with(&t.r(), &[format!("{}/.", t.r())], &bin).is_err());
        assert!(trash_with(&t.r(), &[format!("{}/sub/..", t.r())], &bin).is_err());
        assert!(trash_with(&t.r(), &[format!("{}/../x", t.r())], &bin).is_err());
        assert!(trash_with("/", &["/".into()], &bin).is_err());
        let home = home().unwrap();
        let err = rename(&lossy(home.parent().unwrap()), &lossy(&home), "x").unwrap_err();
        assert!(err.contains("home folder"), "{err}");
        assert!(rename(&t.r(), "a.txt", "b.txt").unwrap_err().contains("absolute"));
        assert_eq!(bin.count(), 0);
        assert!(t.has("a.txt"));
    }

    #[test]
    fn paths_outside_the_root_are_refused_as_source_or_destination() {
        let t = Tree::new();
        let other = Tree::new();
        t.file("a.txt", "A");
        other.file("o.txt", "O");
        let bin = FakeBin::new();
        assert!(transfer(&t.r(), &[other.s("o.txt")], &t.r(), Conflict::Skip, Mode::Move, &bin).is_err());
        assert!(transfer(&t.r(), &[t.s("a.txt")], &other.r(), Conflict::Skip, Mode::Copy, &bin).is_err());
        assert!(move_exact_with(&t.r(), &t.s("a.txt"), &other.s("a.txt"), &bin).is_err());
        assert!(create_file(&t.r(), &other.r(), "x.md", true).is_err());
        assert!(other.has("o.txt") && t.has("a.txt") && !other.has("a.txt") && !other.has("x.md"));
    }

    #[test]
    fn git_folders_are_refused_in_any_letter_case() {
        let t = Tree::new();
        t.file(".git/config", "c");
        t.file(".GIT/HEAD", "h");
        t.file("sub/.Git/x", "x");
        t.file("a.txt", "A");
        let bin = FakeBin::new();
        for bad in [".git", ".git/config", ".GIT", ".GIT/HEAD", "sub/.Git/x"] {
            assert!(trash_with(&t.r(), &[t.s(bad)], &bin).is_err(), "{bad}");
            assert!(mv(&t, &[bad], "sub", Conflict::Skip, &bin).is_err(), "{bad}");
            assert!(rename(&t.r(), &t.s(bad), "y").is_err(), "{bad}");
        }
        for dest in [".git", ".GIT", "sub/.Git"] {
            assert!(mv(&t, &["a.txt"], dest, Conflict::Skip, &bin).is_err(), "{dest}");
            assert!(create_folder(&t.r(), &t.s(dest), "n").is_err(), "{dest}");
            assert!(create_file(&t.r(), &t.s(dest), "n.md", true).is_err(), "{dest}");
        }
        assert_eq!(bin.count(), 0);
        assert!(t.has("a.txt"));
    }

    #[test]
    fn a_symlink_is_moved_as_a_link_and_never_followed_out_of_the_root() {
        let t = Tree::new();
        let outside = Tree::new();
        outside.file("secret.txt", "S");
        symlink(outside.p("secret.txt"), t.p("link")).unwrap();
        symlink(&outside.root, t.p("dirlink")).unwrap();
        t.dir("dest");
        let bin = FakeBin::new();

        mv(&t, &["link"], "dest", Conflict::Skip, &bin).unwrap();
        assert!(fs::symlink_metadata(t.p("dest/link")).unwrap().file_type().is_symlink());
        cp(&t, &["dest/link"], "", Conflict::Skip, &bin).unwrap();
        assert!(fs::symlink_metadata(t.p("link")).unwrap().file_type().is_symlink(), "copied as a link");
        assert_eq!(outside.read("secret.txt"), "S");

        assert!(mv(&t, &["dirlink/secret.txt"], "dest", Conflict::Skip, &bin).is_err(), "source through a link");
        assert!(mv(&t, &["dest/link"], "dirlink", Conflict::Skip, &bin).is_err(), "destination through a link");
        assert!(create_folder(&t.r(), &t.s("dirlink"), "x").is_err());
        assert!(rename(&t.r(), &t.s("dirlink/secret.txt"), "y").is_err());
        assert!(outside.has("secret.txt") && !outside.has("x") && !outside.has("link"));
    }

    #[test]
    fn a_permission_denied_destination_fails_cleanly() {
        let t = Tree::new();
        t.file("a.txt", "A");
        t.dir("locked");
        chmod(&t.p("locked"), 0o555);
        let err = mv(&t, &["a.txt"], "locked", Conflict::Skip, &FakeBin::new());
        let err2 = cp(&t, &["a.txt"], "locked", Conflict::Skip, &FakeBin::new());
        chmod(&t.p("locked"), 0o755);
        assert!(err.unwrap_err().contains("a.txt"));
        assert!(err2.is_err());
        assert_eq!(t.read("a.txt"), "A");
        assert!(!t.has("locked/a.txt"));
    }

    #[test]
    fn a_failed_move_puts_the_earlier_items_back() {
        let t = Tree::new();
        t.file("one/a.txt", "A");
        t.file("one/b.txt", "B");
        t.file("two/c.txt", "C");
        t.file("dest/b.txt", "old b");
        t.dir("dest");
        let bin = FakeBin::new();
        chmod(&t.p("two"), 0o555);
        let res = mv(&t, &["one/a.txt", "one/b.txt", "two/c.txt"], "dest", Conflict::Replace, &bin);
        chmod(&t.p("two"), 0o755);
        let err = res.unwrap_err();
        assert!(err.contains("c.txt") && err.contains("put back"), "{err}");
        assert_eq!(t.read("one/a.txt"), "A");
        assert_eq!(t.read("one/b.txt"), "B");
        assert_eq!(t.read("dest/b.txt"), "old b", "the replaced item came back from the Trash");
        assert_eq!(t.read("two/c.txt"), "C");
        assert!(!t.has("dest/a.txt"));
        assert_eq!(bin.count(), 0);
    }

    #[test]
    fn a_failed_copy_removes_the_copies_it_made() {
        let t = Tree::new();
        t.file("a.txt", "A");
        t.file("dir/ok.txt", "ok");
        t.file("dir/z-locked.txt", "no");
        t.dir("dest");
        chmod(&t.p("dir/z-locked.txt"), 0o000);
        let res = cp(&t, &["a.txt", "dir"], "dest", Conflict::Skip, &FakeBin::new());
        chmod(&t.p("dir/z-locked.txt"), 0o644);
        assert!(res.is_err());
        assert_eq!(fs::read_dir(t.p("dest")).unwrap().count(), 0, "no copy and no partial folder left");
    }

    #[test]
    fn a_failed_trash_restores_the_items_already_trashed() {
        let t = Tree::new();
        t.file("a.txt", "A");
        t.file("b.txt", "B");
        t.file("stuck.txt", "S");
        let bin = FakeBin::failing(vec!["stuck.txt"]);
        let err = trash_with(&t.r(), &[t.s("a.txt"), t.s("b.txt"), t.s("stuck.txt")], &bin).unwrap_err();
        assert!(err.contains("stuck.txt"), "{err}");
        assert!(t.has("a.txt") && t.has("b.txt") && t.has("stuck.txt"));
        assert_eq!(bin.count(), 0);
    }

    #[test]
    fn overlapping_or_same_named_selections_are_refused_before_anything_changes() {
        let t = Tree::new();
        t.file("a/x.txt", "1");
        t.file("b/x.txt", "2");
        t.dir("dest");
        let bin = FakeBin::new();
        assert!(mv(&t, &["a", "a/x.txt"], "dest", Conflict::Skip, &bin).unwrap_err().contains("overlap"));
        assert!(mv(&t, &["a/x.txt", "b/x.txt"], "dest", Conflict::Skip, &bin).unwrap_err().contains("named"));
        assert!(trash_with(&t.r(), &[t.s("a"), t.s("a/x.txt")], &bin).is_err());
        assert!(mv(&t, &[], "dest", Conflict::Skip, &bin).is_err());
        assert!(t.has("a/x.txt") && t.has("b/x.txt"));
    }

    #[test]
    fn trash_records_where_each_item_went_and_restore_puts_it_back() {
        let t = Tree::new();
        t.file("a.txt", "A");
        t.file("d/b.md", "B");
        let bin = FakeBin::new();
        let rec = trash_with(&t.r(), &[t.s("a.txt"), t.s("d")], &bin).unwrap();
        assert_eq!(rec.kind, OpKind::Trash);
        assert!(!t.has("a.txt") && !t.has("d"));
        for i in &rec.items {
            let back = restore_with(&t.r(), i.to.as_ref().unwrap(), i.from.as_ref().unwrap(), None, &bin).unwrap();
            assert_eq!(back.kind, OpKind::Restore);
            assert_eq!(back.items[0].to, i.from);
        }
        assert_eq!(t.read("a.txt"), "A");
        assert_eq!(t.read("d/b.md"), "B");
    }

    #[test]
    fn restore_fails_clearly_when_the_item_left_the_trash_or_the_spot_is_taken() {
        let t = Tree::new();
        t.file("a.txt", "old");
        let bin = FakeBin::new();
        let rec = trash_with(&t.r(), &[t.s("a.txt")], &bin).unwrap();
        let trashed = rec.items[0].to.clone().unwrap();
        t.file("a.txt", "newcomer");

        assert_eq!(restore_with(&t.r(), &trashed, &t.s("a.txt"), None, &bin).unwrap_err(), DESTINATION_EXISTS);
        let skip = restore_with(&t.r(), &trashed, &t.s("a.txt"), Some(Conflict::Skip), &bin).unwrap();
        assert_eq!(skip.items[0].outcome, Outcome::Skipped);
        let both = restore_with(&t.r(), &trashed, &t.s("a.txt"), Some(Conflict::KeepBoth), &bin).unwrap();
        assert_eq!(both.items[0].to.as_deref(), Some(t.s("a 2.txt").as_str()));
        assert_eq!(t.read("a 2.txt"), "old");

        let again = trash_with(&t.r(), &[t.s("a 2.txt")], &bin).unwrap().items[0].to.clone().unwrap();
        let replaced = restore_with(&t.r(), &again, &t.s("a.txt"), Some(Conflict::Replace), &bin).unwrap();
        assert_eq!(t.read("a.txt"), "old");
        let r = replaced.items[0].replaced.as_ref().unwrap();
        assert_eq!(fs::read_to_string(&r.trashed).unwrap(), "newcomer");

        let gone = restore_with(&t.r(), &again, &t.s("a.txt"), None, &bin).unwrap_err();
        assert!(gone.contains("no longer in the Trash"), "{gone}");
        let not_trash = restore_with(&t.r(), &t.s("a.txt"), &t.s("b.txt"), None, &bin).unwrap_err();
        assert!(not_trash.contains("no longer in the Trash"), "{not_trash}");
        let gone_dir = restore_with(&t.r(), &r.trashed, &t.s("vanished/a.txt"), None, &bin).unwrap_err();
        assert!(gone_dir.contains("came from is gone"), "{gone_dir}");
    }

    #[test]
    fn move_exact_puts_an_item_at_a_free_path_only() {
        let t = Tree::new();
        t.file("x/a 2.txt", "A");
        t.file("taken.txt", "T");
        let bin = FakeBin::new();
        let rec = move_exact_with(&t.r(), &t.s("x/a 2.txt"), &t.s("a.txt"), &bin).unwrap();
        assert_eq!(rec.items[0].to.as_deref(), Some(t.s("a.txt").as_str()));
        assert_eq!(t.read("a.txt"), "A");
        assert!(move_exact_with(&t.r(), &t.s("a.txt"), &t.s("taken.txt"), &bin).unwrap_err().contains("already exists"));
        assert_eq!(t.read("taken.txt"), "T");
    }

    #[test]
    fn create_file_refuses_a_non_note_name_unless_any_type_is_allowed() {
        let t = Tree::new();
        let bare = create_file(&t.r(), &t.r(), "todo", false).unwrap();
        assert_eq!(bare.items[0].to.as_deref(), Some(t.s("todo.md").as_str()));
        create_file(&t.r(), &t.r(), "log.txt", false).unwrap();
        create_file(&t.r(), &t.r(), "notes.markdown", false).unwrap();
        for code in ["main.rs", "config.json", "Makefile.in"] {
            let err = create_file(&t.r(), &t.r(), code, false).unwrap_err();
            assert!(err.contains("only .md and .txt unless you enable any file type in Settings"), "{err}");
            assert!(!t.has(code) && !t.has(&format!("{code}.md")), "{code} must not be created in any form");
        }

        let any = create_file(&t.r(), &t.r(), "main.rs", true).unwrap();
        assert_eq!(any.kind, OpKind::CreateFile);
        assert_eq!(t.read("main.rs"), "");
        fs::write(t.p("main.rs"), "keep").unwrap();
        assert!(create_file(&t.r(), &t.r(), "main.rs", true).unwrap_err().contains("already exists"));
        assert_eq!(t.read("main.rs"), "keep");
        for bad in ["", ".env", "a/b", "..", "x:y", &"n".repeat(201)] {
            assert!(create_file(&t.r(), &t.r(), bad, true).is_err(), "{bad:?}");
        }
    }

    /// The destination appears between the existence check and the rename: the rename must fail and
    /// leave it alone, for a file and for an empty folder (which a plain rename would replace).
    #[test]
    fn a_destination_that_appears_after_the_check_is_never_overwritten() {
        let t = Tree::new();
        t.file("a.txt", "mine");
        t.file("b.txt", "theirs");
        t.dir("src");
        t.file("src/x.txt", "x");
        t.dir("empty");
        for (src, dst) in [("a.txt", "b.txt"), ("src", "empty")] {
            #[cfg(target_os = "macos")]
            assert_eq!(rename_exclusive(&t.p(src), &t.p(dst)).unwrap_err().raw_os_error(), Some(libc::EEXIST));
            let err = rename_new(&t.p(src), &t.p(dst)).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::AlreadyExists, "{src} -> {dst}");
            let err = checked_rename(&t.p(src), &t.p(dst)).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::AlreadyExists, "checked {src} -> {dst}");
            let mut journal = Journal::default();
            let err = move_entry(&t.p(src), &t.p(dst), &FakeBin::new(), &mut journal).unwrap_err();
            assert!(err.contains("already exists"), "{err}");
            assert!(journal.0.is_empty());
        }
        assert_eq!(t.read("a.txt"), "mine");
        assert_eq!(t.read("b.txt"), "theirs");
        assert_eq!(t.read("src/x.txt"), "x");
        assert_eq!(fs::read_dir(t.p("empty")).unwrap().count(), 0);
        rename_new(&t.p("a.txt"), &t.p("c.txt")).unwrap();
        assert!(!t.has("a.txt") && t.read("c.txt") == "mine");
    }

    #[test]
    fn create_folder_records_the_new_folder_and_never_overwrites() {
        let t = Tree::new();
        let rec = create_folder(&t.r(), &t.r(), "ideas").unwrap();
        assert_eq!(rec.kind, OpKind::CreateFolder);
        assert!(t.p("ideas").is_dir());
        assert!(create_folder(&t.r(), &t.r(), "ideas").is_err());
    }

    #[test]
    fn a_cross_device_move_trashes_the_original_only_after_a_full_copy() {
        let t = Tree::new();
        t.file("src/a.txt", "A");
        let bin = FakeBin::new();
        let mut journal = Journal::default();
        copy_then_trash(&t.p("src"), &t.p("moved"), &bin, &mut journal).unwrap();
        assert_eq!(t.read("moved/a.txt"), "A");
        assert!(!t.has("src"));
        assert_eq!(bin.count(), 1);

        t.file("bad/ok.txt", "ok");
        t.file("bad/z.txt", "z");
        chmod(&t.p("bad/z.txt"), 0o000);
        let res = copy_then_trash(&t.p("bad"), &t.p("bad-moved"), &bin, &mut Journal::default());
        chmod(&t.p("bad/z.txt"), 0o644);
        assert!(res.is_err());
        assert!(t.has("bad/z.txt") && !t.has("bad-moved"), "original kept, partial copy removed");
        assert_eq!(bin.count(), 1);
    }

    #[test]
    fn records_serialize_in_the_shape_the_frontend_reads() {
        let rec = record(
            OpKind::CreateFolder,
            vec![item(None, Some(Path::new("/r/a")), Outcome::KeptBoth, Some(Replaced { original: "o".into(), trashed: "t".into() }))],
        );
        let v = serde_json::to_value(rec).unwrap();
        assert_eq!(
            v,
            serde_json::json!({"kind": "create_folder", "items": [
                {"from": null, "to": "/r/a", "outcome": "kept_both", "replaced": {"original": "o", "trashed": "t"}}
            ]})
        );
        let c: Conflict = serde_json::from_str("\"keep_both\"").unwrap();
        assert_eq!(c, Conflict::KeepBoth);
    }

    #[test]
    fn writes_run_only_in_an_open_root_that_is_not_home_above_home_or_a_system_folder() {
        let t = Tree::new();
        let other = Tree::new();
        let roots = OpenRoots::default();
        assert!(roots.writable(&t.r()).unwrap_err().contains("not open in Margin"));
        roots.register(&t.r()).unwrap();
        assert_eq!(roots.writable(&t.r()).unwrap(), t.root);
        assert!(roots.writable(&other.r()).is_err(), "only the registered root");
        let home = home().unwrap();
        for dangerous in [lossy(&home), lossy(home.parent().unwrap()), "/".into(), "/Library".into(), "/tmp".into()] {
            roots.register(&dangerous).unwrap();
            let err = roots.writable(&dangerous).unwrap_err();
            assert!(err.contains("home folder, the disk root or a system folder"), "{dangerous}: {err}");
        }
        assert!(roots.writable(&format!("{}/missing", t.r())).is_err());
    }

    #[test]
    fn undo_moves_refuse_a_new_dot_name_but_put_an_item_back_under_its_own() {
        let t = Tree::new();
        let bin = FakeBin::new();
        t.file("note.md", "n");
        t.file(".gitignore", "g");
        t.dir("dest");
        for bad in [".zshrc", "com.evil\nplist"] {
            let err = move_exact_with(&t.r(), &t.s("note.md"), &format!("{}/{bad}", t.r()), &bin).unwrap_err();
            assert!(err.contains("Names can't"), "{bad:?}: {err}");
        }
        let rec = mv(&t, &[".gitignore"], "dest", Conflict::Skip, &bin).unwrap();
        move_exact_with(&t.r(), rec.items[0].to.as_ref().unwrap(), &t.s(".gitignore"), &bin).unwrap();
        assert_eq!(t.read(".gitignore"), "g");

        let trashed = trash_with(&t.r(), &[t.s("note.md")], &bin).unwrap().items[0].to.clone().unwrap();
        let err = restore_with(&t.r(), &trashed, &t.s(".zshrc"), None, &bin).unwrap_err();
        assert!(err.contains("Names can't"), "{err}");
        restore_with(&t.r(), &trashed, &t.s("note.md"), None, &bin).unwrap();
        let dot = trash_with(&t.r(), &[t.s(".gitignore")], &bin).unwrap().items[0].to.clone().unwrap();
        let fake_trash_name = Path::new(&dot).file_name().unwrap().to_string_lossy().into_owned();
        assert!(restore_with(&t.r(), &dot, &t.s(&fake_trash_name), None, &bin).is_ok(), "the name it has in the Trash");
    }

    #[test]
    fn copying_a_folder_with_a_pipe_refuses_quickly_and_leaves_no_partial_copy() {
        let t = Tree::new();
        t.file("dir/a.txt", "A");
        assert!(std::process::Command::new("mkfifo").arg(t.p("dir/z-pipe")).status().unwrap().success());
        t.dir("dest");
        let (root, src, dest) = (t.r(), t.s("dir"), t.s("dest"));
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(transfer(&root, &[src], &dest, Conflict::Skip, Mode::Copy, &FakeBin::new()));
        });
        let res = rx.recv_timeout(std::time::Duration::from_secs(10)).expect("copying a pipe must not hang");
        let err = res.unwrap_err();
        assert!(err.contains("pipe, socket or device"), "{err}");
        assert_eq!(fs::read_dir(t.p("dest")).unwrap().count(), 0);
    }

    #[test]
    fn rolling_back_a_copy_removes_read_only_folders_it_made() {
        let t = Tree::new();
        t.file("copy/sub/x.txt", "x");
        t.file("copy/y.txt", "y");
        chmod(&t.p("copy/sub"), 0o555);
        chmod(&t.p("copy"), 0o555);
        let res = remove_own(&t.p("copy"));
        if t.has("copy") {
            chmod(&t.p("copy"), 0o755);
            chmod(&t.p("copy/sub"), 0o755);
        }
        res.unwrap();
        assert!(!t.has("copy"));
    }

    #[test]
    fn renaming_onto_a_hard_link_of_itself_is_refused_not_reported_done() {
        let t = Tree::new();
        t.file("a.txt", "A");
        fs::hard_link(t.p("a.txt"), t.p("b.txt")).unwrap();
        let err = rename(&t.r(), &t.s("a.txt"), "b.txt").unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert!(t.has("a.txt") && t.has("b.txt"));
    }

    #[test]
    fn two_selected_items_with_one_name_can_go_to_the_trash_together() {
        let t = Tree::new();
        let bin = FakeBin::new();
        t.file("a/x.txt", "1");
        t.file("b/x.txt", "2");
        let rec = trash_with(&t.r(), &[t.s("a/x.txt"), t.s("b/x.txt")], &bin).unwrap();
        assert_eq!(rec.items.len(), 2);
        assert!(!t.has("a/x.txt") && !t.has("b/x.txt"));
    }

    /// Removes an item from the real Trash when the test ends, pass or fail.
    struct TrashCleanup(Vec<PathBuf>);

    impl Drop for TrashCleanup {
        fn drop(&mut self) {
            for p in &self.0 {
                if SystemTrash.holds(p) {
                    let _ = remove_own(p);
                }
            }
        }
    }

    /// Uses the real macOS Trash with one uniquely named temporary file and symlink, and deletes both
    /// from the Trash afterwards. Ignored so `task check` never touches the owner's Trash; run with
    /// `cargo test real_trash -- --ignored`.
    #[test]
    #[ignore = "touches the real ~/.Trash"]
    fn real_trash_returns_the_location_and_restore_brings_it_back() {
        let t = Tree::new();
        let outside = Tree::new();
        let unique = format!("margin-test-{}-{}", std::process::id(), t.root.file_name().unwrap().to_string_lossy());
        t.file(&format!("{unique}.txt"), "T");
        outside.file("target.txt", "keep");
        symlink(outside.p("target.txt"), t.p(&format!("{unique}.link"))).unwrap();

        let rec = trash_items(&t.r(), &[t.s(&format!("{unique}.txt")), t.s(&format!("{unique}.link"))]).unwrap();
        let trashed: Vec<PathBuf> = rec.items.iter().map(|i| PathBuf::from(i.to.as_ref().unwrap())).collect();
        let _cleanup = TrashCleanup(trashed.clone());
        assert!(trashed.iter().all(|p| SystemTrash.holds(p) && exists(p)), "{trashed:?}");
        assert!(fs::symlink_metadata(&trashed[1]).unwrap().file_type().is_symlink(), "the link itself was trashed");
        assert_eq!(outside.read("target.txt"), "keep");

        let back = restore_from_trash(&t.r(), &lossy(&trashed[0]), &t.s(&format!("{unique}.txt")), None).unwrap();
        assert_eq!(back.items[0].outcome, Outcome::Done);
        assert_eq!(t.read(&format!("{unique}.txt")), "T");
        assert!(!exists(&trashed[0]));
    }
}
