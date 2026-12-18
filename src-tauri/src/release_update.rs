//! Updating a downloaded copy of Margin from the latest published GitHub release.
//!
//! The release is read from GitHub's public API without a token, its .dmg is checked against the
//! `.sha256` file published next to it, and the app inside is verified, staged next to the running
//! bundle and swapped in atomically. The previous copy goes to `previous/Margin.app` in the state dir,
//! where `scripts/rollback.sh` also looks. Network access and the system tools (`hdiutil`, `ditto`,
//! `codesign`, `xattr`) are behind the `Net` and `Tools` traits; the real ones are in `release_sys.rs`.
//! This module writes only the app bundle it replaces, the staging and work folders it makes, and the
//! previous copy; never a file in a reviewed tree.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fmt,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use url::Url;

pub const REPO: &str = "jpoirier-nfit/margin";
pub const BUNDLE_ID: &str = "com.jpoirier.margin";
pub const API_URL: &str = "https://api.github.com/repos/jpoirier-nfit/margin/releases/latest";
pub const MAX_API_BYTES: u64 = 1024 * 1024;
pub const MAX_DMG_BYTES: u64 = 500 * 1024 * 1024;
pub const MAX_SUM_BYTES: u64 = 4096;
pub const MAX_REDIRECTS: usize = 5;
const MAX_PLIST_BYTES: u64 = 1024 * 1024;

/// What a request is for: it decides the hosts the request and its redirects may reach.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Api,
    Asset,
}

impl Kind {
    pub fn hosts(self) -> &'static [&'static str] {
        match self {
            Kind::Api => &["api.github.com"],
            // A release download answers with a redirect to GitHub's release asset storage.
            Kind::Asset => &["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetError {
    Status(u16),
    Other(String),
}

impl fmt::Display for NetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            NetError::Status(code) => write!(f, "GitHub answered {code}"),
            NetError::Other(msg) => f.write_str(msg),
        }
    }
}

/// HTTPS GETs. `get` writes at most `limit` bytes of the body to `out` and returns how many it wrote.
pub trait Net {
    fn get(&self, url: &str, kind: Kind, limit: u64, out: &mut dyn Write) -> Result<u64, NetError>;
}

/// The system tools an install runs.
pub trait Tools {
    /// Mounts `dmg` read-only at `mountpoint`, which exists and is empty.
    fn attach(&self, dmg: &Path, mountpoint: &Path) -> Result<(), String>;
    fn detach(&self, mountpoint: &Path) -> Result<(), String>;
    /// Copies the bundle `from` to `to`, which does not exist yet.
    fn copy_bundle(&self, from: &Path, to: &Path) -> Result<(), String>;
    /// Checks the bundle's code signature seals every file in it (ad hoc signatures pass).
    fn verify_signature(&self, app: &Path) -> Result<(), String>;
    fn clear_quarantine(&self, app: &Path) -> Result<(), String>;
}

/// `X.Y.Z`: each part 1 to 9 digits, no leading zeros.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(u32, u32, u32);

impl Version {
    pub fn parse(s: &str) -> Option<Version> {
        let mut parts = s.split('.');
        let mut next = || {
            let p = parts.next()?;
            let ok = !p.is_empty() && p.len() <= 9 && p.bytes().all(|b| b.is_ascii_digit()) && (p == "0" || !p.starts_with('0'));
            if ok { p.parse().ok() } else { None }
        };
        let v = Version(next()?, next()?, next()?);
        parts.next().is_none().then_some(v)
    }

    /// `vX.Y.Z`.
    pub fn parse_tag(tag: &str) -> Option<Version> {
        Version::parse(tag.strip_prefix('v')?)
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}

#[derive(Deserialize, Clone, Debug)]
struct ApiAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    #[serde(default)]
    state: Option<String>,
}

/// The latest published release, before its assets are checked.
#[derive(Debug)]
pub struct Latest {
    pub version: Version,
    pub tag: String,
    assets: Vec<ApiAsset>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asset {
    pub name: String,
    pub url: String,
    pub size: u64,
}

/// A release ready to install: its .dmg and that .dmg's checksum file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub version: Version,
    pub tag: String,
    pub dmg: Asset,
    pub sum: Asset,
}

pub fn dmg_name(v: Version) -> String {
    format!("Margin_{v}_universal.dmg")
}

pub fn download_url(tag: &str, name: &str) -> String {
    format!("https://github.com/{REPO}/releases/download/{tag}/{name}")
}

pub fn notes_url(tag: &str) -> String {
    format!("https://github.com/{REPO}/releases/tag/{tag}")
}

/// Reads the API's answer for the latest release. Drafts and pre-releases never count.
pub fn parse_latest(json: &[u8]) -> Result<Latest, String> {
    let r: ApiRelease = serde_json::from_slice(json).map_err(|_| "GitHub's answer about the latest release could not be read.".to_string())?;
    if r.draft || r.prerelease {
        return Err("The latest release is not published yet.".into());
    }
    let version = Version::parse_tag(&r.tag_name)
        .ok_or_else(|| format!("The latest release's tag \"{}\" is not a vX.Y.Z version.", r.tag_name.chars().take(40).collect::<String>()))?;
    Ok(Latest { version, tag: r.tag_name, assets: r.assets })
}

/// The release's .dmg and checksum file, refused unless each is named, sized and placed as the release
/// workflow makes them.
pub fn select_assets(latest: &Latest) -> Result<Release, String> {
    let want_dmg = dmg_name(latest.version);
    let want_sum = format!("{want_dmg}.sha256");
    let pick = |name: &str, max: u64| -> Result<Asset, String> {
        let a = latest
            .assets
            .iter()
            .find(|a| a.name == name)
            .ok_or_else(|| format!("Release {} has no {name}, so it cannot be installed from Margin.", latest.tag))?;
        let url = download_url(&latest.tag, name);
        if a.browser_download_url != url {
            return Err(format!("Release {}'s {name} is not stored where GitHub keeps release files.", latest.tag));
        }
        if a.state.as_deref().is_some_and(|s| s != "uploaded") {
            return Err(format!("Release {}'s {name} has not finished uploading.", latest.tag));
        }
        if a.size == 0 || a.size > max {
            return Err(format!("Release {}'s {name} is {} bytes, outside what Margin accepts.", latest.tag, a.size));
        }
        Ok(Asset { name: name.to_string(), url, size: a.size })
    };
    Ok(Release { version: latest.version, tag: latest.tag.clone(), dmg: pick(&want_dmg, MAX_DMG_BYTES)?, sum: pick(&want_sum, MAX_SUM_BYTES)? })
}

/// An https URL on one of `hosts`, on the default port, with no user name or password in it.
pub fn check_url(url: &Url, hosts: &[&str]) -> Result<(), String> {
    let host = url.host_str().unwrap_or_default();
    if url.scheme() != "https" {
        return Err(format!("Refused a download that is not https ({host})."));
    }
    if !hosts.contains(&host) || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return Err(format!("Refused a download from {host}, which is not GitHub."));
    }
    Ok(())
}

/// Where a redirect from `from` leads, refused unless `check_url` accepts it.
pub fn check_redirect(from: &Url, location: Option<&str>, hosts: &[&str]) -> Result<Url, String> {
    let location = location.ok_or("GitHub sent a redirect without a location.")?;
    let to = from.join(location).map_err(|_| "GitHub sent a redirect Margin could not read.".to_string())?;
    check_url(&to, hosts)?;
    Ok(to)
}

/// Copies `from` to `to` and returns how many bytes it copied, refusing more than `limit`.
pub fn copy_limited(from: &mut dyn Read, to: &mut dyn Write, limit: u64) -> io::Result<u64> {
    let mut total = 0u64;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = from.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > limit {
            return Err(io::Error::other(format!("more than {limit} bytes")));
        }
        to.write_all(&buf[..n])?;
    }
    Ok(total)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Reads a `sha256sum` line, `<64 hex>  <name>` (or `<hex> *<name>`), for the file `name` and returns
/// the hash in lower case.
pub fn parse_checksum(text: &[u8], name: &str) -> Result<String, String> {
    let bad = || format!("The checksum file for {name} could not be read.");
    let text = std::str::from_utf8(text).map_err(|_| bad())?;
    let line = text.strip_suffix('\n').unwrap_or(text);
    if line.contains('\n') || line.contains('\r') {
        return Err(bad());
    }
    let (hash, rest) = line.split_at_checked(64).ok_or_else(bad)?;
    if !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(bad());
    }
    let file = rest.strip_prefix("  ").or_else(|| rest.strip_prefix(" *")).ok_or_else(bad)?;
    if file != name {
        return Err(format!("The checksum file is for \"{}\", not {name}.", file.chars().take(80).collect::<String>()));
    }
    Ok(hash.to_ascii_lowercase())
}

/// The bundle's Info.plist names Margin and `version`.
pub fn check_bundle(app: &Path, version: Version) -> Result<(), String> {
    let (id, short) = bundle_identity(app)?;
    if id != BUNDLE_ID {
        return Err(format!("The app in the download is \"{id}\", not Margin."));
    }
    if short != version.to_string() {
        return Err(format!("The app in the download says version {short}, not {version}."));
    }
    Ok(())
}

/// CFBundleIdentifier and CFBundleShortVersionString of a bundle.
fn bundle_identity(app: &Path) -> Result<(String, String), String> {
    let path = app.join("Contents/Info.plist");
    let unreadable = || format!("{} has no readable Info.plist.", app.display());
    let meta = fs::symlink_metadata(&path).map_err(|_| unreadable())?;
    if !meta.is_file() || meta.len() > MAX_PLIST_BYTES {
        return Err(unreadable());
    }
    let plist = plist::Value::from_file(&path).map_err(|_| unreadable())?;
    let dict = plist.as_dictionary().ok_or_else(unreadable)?;
    let field = |k: &str| dict.get(k).and_then(|v| v.as_string()).map(str::to_string).ok_or_else(unreadable);
    Ok((field("CFBundleIdentifier")?, field("CFBundleShortVersionString")?))
}

/// The one `Margin.app` at the top of a mounted volume, a real folder and the only `.app` there.
pub fn find_app(volume: &Path) -> Result<PathBuf, String> {
    let entries = fs::read_dir(volume).map_err(|e| format!("Could not read the mounted download: {e}."))?;
    let apps: Vec<_> = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().to_ascii_lowercase().ends_with(".app"))
        .collect();
    match apps.as_slice() {
        [one] if one.file_name() == "Margin.app" && one.file_type().is_ok_and(|t| t.is_dir()) => Ok(one.path()),
        _ => Err("The download does not hold exactly one Margin.app.".into()),
    }
}

/// The bundle that holds the running executable (`X.app/Contents/MacOS/<exe>`), refused unless it is a
/// Margin bundle this account can replace.
pub fn destination(exe: &Path) -> Result<PathBuf, String> {
    let exe = fs::canonicalize(exe).map_err(|e| format!("Could not find the running app: {e}."))?;
    let macos = exe.parent();
    let contents = macos.and_then(Path::parent);
    let bundle = contents.and_then(Path::parent);
    let ok = macos.is_some_and(|p| p.ends_with("MacOS")) && contents.is_some_and(|p| p.ends_with("Contents"));
    let bundle = match bundle {
        Some(b) if ok && b.extension().is_some_and(|e| e == "app") => b.to_path_buf(),
        _ => return Err("This copy of Margin is not running from an app bundle, so it cannot replace itself.".into()),
    };
    let text = bundle.to_string_lossy();
    if text.contains("/AppTranslocation/") || text.starts_with("/Volumes/") {
        return Err("Move Margin to your Applications folder and open it from there, then check again.".into());
    }
    let (id, _) = bundle_identity(&bundle)?;
    if id != BUNDLE_ID {
        return Err("The running app is not Margin's bundle, so it is not replaced.".into());
    }
    let parent = bundle.parent().ok_or("The running app has no folder around it.")?;
    if !writable(&bundle) || !writable(parent) {
        return Err(format!(
            "Margin cannot replace itself in {}: this account cannot write there. Download the new version from the Releases page.",
            parent.display()
        ));
    }
    Ok(bundle)
}

fn writable(p: &Path) -> bool {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let Ok(c) = CString::new(p.as_os_str().as_bytes()) else { return false };
    // SAFETY: a valid NUL-terminated string that outlives the call.
    unsafe { libc::access(c.as_ptr(), libc::W_OK) == 0 }
}

/// Fetches the latest published release.
pub fn fetch_latest(net: &dyn Net) -> Result<Latest, String> {
    let mut body = Vec::new();
    match net.get(API_URL, Kind::Api, MAX_API_BYTES, &mut body) {
        Ok(_) => parse_latest(&body),
        Err(NetError::Status(404)) => Err("No release of Margin has been published yet.".into()),
        Err(NetError::Status(403 | 429)) => Err("GitHub is limiting requests right now. Try again in a while.".into()),
        Err(e) => Err(format!("Could not check GitHub for a release: {e}.")),
    }
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub current: String,
    pub latest: String,
    pub newer: bool,
    pub tag: String,
    pub notes_url: String,
}

/// Compares the latest published release with `current`. A newer release must also be installable.
pub fn check(net: &dyn Net, current: Version) -> Result<Check, String> {
    let latest = fetch_latest(net)?;
    let newer = latest.version > current;
    if newer {
        select_assets(&latest)?;
    }
    Ok(Check {
        current: current.to_string(),
        latest: latest.version.to_string(),
        newer,
        notes_url: notes_url(&latest.tag),
        tag: latest.tag,
    })
}

/// The latest release when it is newer than `current` and installable.
pub fn newer_release(net: &dyn Net, current: Version) -> Result<Release, String> {
    let latest = fetch_latest(net)?;
    if latest.version <= current {
        return Err(format!("Margin {current} is up to date."));
    }
    select_assets(&latest)
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Downloading,
    Verifying,
    Installing,
}

/// Where an install works: the bundle it replaces, where the replaced copy goes, and a folder in which
/// it makes its own fresh work folder.
pub struct Paths {
    pub dest: PathBuf,
    pub previous: PathBuf,
    pub work_root: PathBuf,
}

/// Removes a folder when dropped.
struct Cleanup(PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Detaches a mounted image when dropped, unless it was detached already.
struct Mounted<'a> {
    tools: &'a dyn Tools,
    at: Option<PathBuf>,
}

impl Mounted<'_> {
    fn detach(&mut self) {
        if let Some(at) = self.at.take() {
            let _ = self.tools.detach(&at);
        }
    }
}

impl Drop for Mounted<'_> {
    fn drop(&mut self) {
        self.detach();
    }
}

fn unique() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    format!("{}-{nanos}", std::process::id())
}

/// Downloads, verifies and installs `release` over `paths.dest`. On any error `paths.dest` is what it
/// was, the image is detached and the work and staging folders are gone.
pub fn install(net: &dyn Net, tools: &dyn Tools, release: &Release, paths: &Paths, progress: &dyn Fn(Phase)) -> Result<(), String> {
    // Leftovers of an install that did not finish.
    if let Ok(old) = fs::read_dir(&paths.work_root) {
        for e in old.filter_map(Result::ok) {
            let _ = fs::remove_dir_all(e.path());
        }
    }
    fs::create_dir_all(&paths.work_root).map_err(|e| format!("Could not make a download folder: {e}."))?;
    let work = paths.work_root.join(unique());
    fs::create_dir(&work).map_err(|e| format!("Could not make a download folder: {e}."))?;
    let _work = Cleanup(work.clone());

    progress(Phase::Downloading);
    let mut sum = Vec::new();
    net.get(&release.sum.url, Kind::Asset, MAX_SUM_BYTES, &mut sum)
        .map_err(|e| format!("Could not download {}: {e}.", release.sum.name))?;
    let want = parse_checksum(&sum, &release.dmg.name)?;
    let dmg = work.join(&release.dmg.name);
    let mut file = File::create_new(&dmg).map_err(|e| format!("Could not save the download: {e}."))?;
    let mut hashing = HashingWriter { inner: &mut file, hash: Sha256::new(), written: 0 };
    let size = net
        .get(&release.dmg.url, Kind::Asset, MAX_DMG_BYTES, &mut hashing)
        .map_err(|e| format!("Could not download {}: {e}.", release.dmg.name))?;
    let got = hex(&hashing.hash.finalize());
    let written = hashing.written;
    file.sync_all().map_err(|e| format!("Could not save the download: {e}."))?;
    drop(file);

    progress(Phase::Verifying);
    if size != written || size != release.dmg.size {
        return Err(format!("The download of {} is incomplete. Try again.", release.dmg.name));
    }
    if got != want {
        return Err(format!("The download of {} does not match its checksum, so it was not installed.", release.dmg.name));
    }

    let mount = work.join("volume");
    fs::create_dir(&mount).map_err(|e| format!("Could not make a folder to open the download in: {e}."))?;
    tools.attach(&dmg, &mount)?;
    let mut mounted = Mounted { tools, at: Some(mount.clone()) };
    let app = find_app(&mount)?;
    check_bundle(&app, release.version)?;

    progress(Phase::Installing);
    let parent = paths.dest.parent().ok_or("The running app has no folder around it.")?;
    let staging = parent.join(format!(".margin-update-{}", unique()));
    fs::create_dir(&staging).map_err(|e| format!("Could not stage the new version next to the app: {e}."))?;
    let staging_guard = Cleanup(staging.clone());
    let staged = staging.join("Margin.app");
    tools.copy_bundle(&app, &staged)?;
    mounted.detach();
    check_bundle(&staged, release.version)?;
    tools.verify_signature(&staged)?;
    tools.clear_quarantine(&staged)?;
    match swap_in(&staged, &paths.dest, &paths.previous, tools) {
        Ok(()) => Ok(()),
        Err(Swap::Restored(msg)) => Err(msg),
        Err(Swap::Stranded(msg)) => {
            // The copy that was running is in the staging folder: keep it there.
            std::mem::forget(staging_guard);
            Err(msg)
        }
    }
}

struct HashingWriter<'a> {
    inner: &'a mut dyn Write,
    hash: Sha256,
    written: u64,
}

impl Write for HashingWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hash.update(&buf[..n]);
        self.written += n as u64;
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// How a swap failed.
#[derive(Debug)]
pub enum Swap {
    /// The app is the original again.
    Restored(String),
    /// The original could not be put back; it is still at the staged path.
    Stranded(String),
}

/// Exchanges `staged` and `dest` in one rename, then moves the replaced copy to `previous`. When that
/// move fails, the exchange is undone, so `dest` is the original again.
pub fn swap_in(staged: &Path, dest: &Path, previous: &Path, tools: &dyn Tools) -> Result<(), Swap> {
    exchange(staged, dest).map_err(|e| Swap::Restored(format!("Could not put the new version in place: {e}. Nothing was changed.")))?;
    // `staged` now holds the copy that was running.
    if let Err(e) = keep_previous(staged, previous, tools) {
        return Err(match exchange(staged, dest) {
            Ok(()) => Swap::Restored(format!("Could not keep the current version as the previous one: {e}. Nothing was changed.")),
            Err(back) => Swap::Stranded(format!(
                "Could not keep the current version ({e}) or put it back ({back}). It is at {}.",
                staged.display()
            )),
        });
    }
    Ok(())
}

/// Moves `old` to `previous`, replacing an older previous copy. Across volumes it copies instead and
/// leaves `old` for the caller to remove.
fn keep_previous(old: &Path, previous: &Path, tools: &dyn Tools) -> Result<(), String> {
    let parent = previous.parent().ok_or("no folder for the previous version")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    match fs::symlink_metadata(previous) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(previous).map_err(|e| e.to_string())?,
        Ok(_) => fs::remove_file(previous).map_err(|e| e.to_string())?,
        Err(_) => {}
    }
    match fs::rename(old, previous) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => tools.copy_bundle(old, previous).inspect_err(|_| {
            let _ = fs::remove_dir_all(previous);
        }),
        Err(e) => Err(e.to_string()),
    }
}

/// Swaps two paths in one `renamex_np(RENAME_SWAP)`; both must exist on one volume.
fn exchange(a: &Path, b: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let c = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput));
    let (a, b) = (c(a)?, c(b)?);
    // SAFETY: both are valid NUL-terminated strings that outlive the call.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, collections::HashMap};

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn versions_parse_strictly() {
        assert_eq!(Version::parse("0.2.0"), Some(Version(0, 2, 0)));
        assert_eq!(Version::parse("10.20.300"), Some(Version(10, 20, 300)));
        assert_eq!(Version::parse("999999999.0.1"), Some(Version(999_999_999, 0, 1)));
        for bad in ["", "1", "1.2", "1.2.3.4", "01.2.3", "1.02.3", "1.2.03", "00.1.1", "1.2.x", "1.2.3-rc1", "1.2.3 ",
            " 1.2.3", "+1.2.3", "1..3", "1000000000.0.0", "1.2.٣", "v1.2.3"] {
            assert_eq!(Version::parse(bad), None, "{bad:?}");
        }
        assert_eq!(Version::parse_tag("v1.2.3"), Some(Version(1, 2, 3)));
        assert_eq!(Version::parse_tag("1.2.3"), None);
        assert_eq!(Version::parse_tag("V1.2.3"), None);
        assert_eq!(Version::parse_tag("vv1.2.3"), None);
    }

    #[test]
    fn only_a_strictly_greater_version_is_newer() {
        assert!(v("0.2.1") > v("0.2.0"));
        assert!(v("0.10.0") > v("0.9.9"));
        assert!(v("1.0.0") > v("0.99.99"));
        assert!(v("2.0.0") > v("1.999.999"));
        assert!(v("0.2.0") <= v("0.2.0"));
        assert!(v("0.1.9") < v("0.2.0"));
        assert_eq!(v("3.4.5").to_string(), "3.4.5");
    }

    fn asset(name: &str, tag: &str, size: u64) -> serde_json::Value {
        serde_json::json!({ "name": name, "browser_download_url": download_url(tag, name), "size": size, "state": "uploaded" })
    }

    fn release_json(tag: &str, draft: bool, prerelease: bool, assets: Vec<serde_json::Value>) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "tag_name": tag, "draft": draft, "prerelease": prerelease, "html_url": "https://example.com/",
            "assets": assets, "body": "notes"
        }))
        .unwrap()
    }

    fn good_json(tag: &str) -> Vec<u8> {
        let ver = &tag[1..];
        release_json(tag, false, false, vec![
            asset(&format!("Margin_{ver}_universal.dmg"), tag, 1000),
            asset(&format!("Margin_{ver}_universal.dmg.sha256"), tag, 92),
            asset(&format!("Margin_{ver}_universal.app.tar.gz"), tag, 900),
        ])
    }

    #[test]
    fn a_published_release_with_its_assets_is_read() {
        let latest = parse_latest(&good_json("v0.3.0")).unwrap();
        assert_eq!((latest.version, latest.tag.as_str()), (v("0.3.0"), "v0.3.0"));
        let r = select_assets(&latest).unwrap();
        assert_eq!(r.dmg.name, "Margin_0.3.0_universal.dmg");
        assert_eq!(r.dmg.url, "https://github.com/jpoirier-nfit/margin/releases/download/v0.3.0/Margin_0.3.0_universal.dmg");
        assert_eq!(r.dmg.size, 1000);
        assert_eq!(r.sum.name, "Margin_0.3.0_universal.dmg.sha256");
    }

    #[test]
    fn a_release_without_its_assets_is_refused() {
        let none = parse_latest(&release_json("v0.3.0", false, false, vec![])).unwrap();
        assert!(select_assets(&none).unwrap_err().contains("has no Margin_0.3.0_universal.dmg"));
        let no_assets_key = parse_latest(br#"{"tag_name":"v0.3.0","draft":false,"prerelease":false}"#).unwrap();
        assert!(select_assets(&no_assets_key).is_err());
        let no_sum = parse_latest(&release_json("v0.3.0", false, false, vec![asset("Margin_0.3.0_universal.dmg", "v0.3.0", 10)])).unwrap();
        assert!(select_assets(&no_sum).unwrap_err().contains(".sha256"));
    }

    #[test]
    fn assets_with_other_names_are_not_used() {
        for name in ["Margin_0.3.1_universal.dmg", "margin_0.3.0_universal.dmg", "Margin_0.3.0_aarch64.dmg", "Margin.dmg",
            "Margin_0.3.0_universal.dmg.zip", " Margin_0.3.0_universal.dmg"] {
            let json = release_json("v0.3.0", false, false, vec![asset(name, "v0.3.0", 10), asset("Margin_0.3.0_universal.dmg.sha256", "v0.3.0", 10)]);
            let err = select_assets(&parse_latest(&json).unwrap()).unwrap_err();
            assert!(err.contains("has no Margin_0.3.0_universal.dmg,"), "{name}: {err}");
        }
    }

    #[test]
    fn drafts_and_prereleases_are_ignored() {
        assert!(parse_latest(&release_json("v9.0.0", true, false, vec![])).unwrap_err().contains("not published"));
        assert!(parse_latest(&release_json("v9.0.0", false, true, vec![])).unwrap_err().contains("not published"));
    }

    #[test]
    fn malformed_answers_are_refused() {
        for bad in [&b""[..], b"null", b"[]", b"{", b"{\"tag_name\":\"v1.0.0\"}", b"{\"tag_name\":1,\"draft\":false,\"prerelease\":false}",
            b"{\"tag_name\":\"v1.0.0\",\"draft\":\"no\",\"prerelease\":false}", b"<html>rate limited</html>"] {
            assert!(parse_latest(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
        for tag in ["1.0.0", "v1.0", "v1.0.0-beta", "v01.0.0", "release-1", "v1.0.0/../x"] {
            assert!(parse_latest(&release_json(tag, false, false, vec![])).unwrap_err().contains("not a vX.Y.Z"), "{tag}");
        }
    }

    #[test]
    fn asset_urls_off_the_release_are_refused() {
        let tag = "v0.3.0";
        let dmg = "Margin_0.3.0_universal.dmg";
        for url in [
            format!("http://github.com/jpoirier-nfit/margin/releases/download/{tag}/{dmg}"),
            format!("https://github.com/someone/margin/releases/download/{tag}/{dmg}"),
            format!("https://github.com/jpoirier-nfit/margin/releases/download/v0.2.0/{dmg}"),
            format!("https://evil.example/jpoirier-nfit/margin/releases/download/{tag}/{dmg}"),
            format!("https://github.com.evil.example/jpoirier-nfit/margin/releases/download/{tag}/{dmg}"),
        ] {
            let mut a = asset(dmg, tag, 10);
            a["browser_download_url"] = url.clone().into();
            let json = release_json(tag, false, false, vec![a, asset(&format!("{dmg}.sha256"), tag, 10)]);
            assert!(select_assets(&parse_latest(&json).unwrap()).unwrap_err().contains("not stored where"), "{url}");
        }
    }

    #[test]
    fn oversized_empty_or_unfinished_assets_are_refused() {
        let tag = "v0.3.0";
        let dmg = "Margin_0.3.0_universal.dmg";
        let sum = format!("{dmg}.sha256");
        let with = |d: serde_json::Value, s: serde_json::Value| select_assets(&parse_latest(&release_json(tag, false, false, vec![d, s])).unwrap());
        assert!(with(asset(dmg, tag, MAX_DMG_BYTES), asset(&sum, tag, 92)).is_ok());
        assert!(with(asset(dmg, tag, MAX_DMG_BYTES + 1), asset(&sum, tag, 92)).is_err());
        assert!(with(asset(dmg, tag, 0), asset(&sum, tag, 92)).is_err());
        assert!(with(asset(dmg, tag, 10), asset(&sum, tag, MAX_SUM_BYTES + 1)).is_err());
        let mut starting = asset(dmg, tag, 10);
        starting["state"] = "starter".into();
        assert!(with(starting, asset(&sum, tag, 92)).unwrap_err().contains("finished uploading"));
    }

    #[test]
    fn only_https_urls_on_the_allowed_hosts_pass() {
        let ok = |u: &str, k: Kind| check_url(&Url::parse(u).unwrap(), k.hosts()).is_ok();
        assert!(ok(API_URL, Kind::Api));
        assert!(!ok(API_URL, Kind::Asset));
        assert!(ok("https://github.com/jpoirier-nfit/margin/releases/download/v1.0.0/a.dmg", Kind::Asset));
        assert!(ok("https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=x", Kind::Asset));
        assert!(ok("https://objects.githubusercontent.com/x", Kind::Asset));
        assert!(!ok("https://github.com/x", Kind::Api));
        assert!(!ok("http://github.com/x", Kind::Asset));
        assert!(!ok("https://github.com:8443/x", Kind::Asset));
        assert!(!ok("https://user:pw@github.com/x", Kind::Asset));
        assert!(!ok("https://user@github.com/x", Kind::Asset));
        assert!(!ok("https://evil.githubusercontent.com/x", Kind::Asset));
        assert!(!ok("https://github.com.evil.example/x", Kind::Asset));
        assert!(!ok("https://GITHUB.COM.evil.example/x", Kind::Asset));
        assert!(!ok("ftp://github.com/x", Kind::Asset));
        assert!(!ok("file:///etc/passwd", Kind::Asset));
    }

    #[test]
    fn redirects_stay_on_https_and_the_allowed_hosts() {
        let from = Url::parse("https://github.com/jpoirier-nfit/margin/releases/download/v1.0.0/a.dmg").unwrap();
        let hosts = Kind::Asset.hosts();
        let go = |loc: Option<&str>| check_redirect(&from, loc, hosts);
        assert_eq!(go(Some("https://release-assets.githubusercontent.com/a?b=c")).unwrap().as_str(), "https://release-assets.githubusercontent.com/a?b=c");
        assert_eq!(go(Some("/jpoirier-nfit/margin/x")).unwrap().as_str(), "https://github.com/jpoirier-nfit/margin/x");
        assert!(go(None).is_err());
        assert!(go(Some("http://release-assets.githubusercontent.com/a")).is_err());
        assert!(go(Some("https://evil.example/a")).is_err());
        assert!(go(Some("//evil.example/a")).is_err());
        assert!(go(Some("https://release-assets.githubusercontent.com.evil.example/a")).is_err());
        assert!(go(Some("https://github.com@evil.example/a")).is_err());
        assert!(go(Some("file:///tmp/a.dmg")).is_err());
    }

    #[test]
    fn copies_stop_past_the_limit() {
        let mut out = Vec::new();
        let n = copy_limited(&mut &b"abc"[..], &mut out, 3).unwrap();
        assert_eq!((n, out.as_slice()), (3, &b"abc"[..]));
        let mut out = Vec::new();
        assert!(copy_limited(&mut &b"abcd"[..], &mut out, 3).is_err());
        assert!(out.len() <= 3);
        let big = vec![7u8; 200_000];
        assert!(copy_limited(&mut big.as_slice(), &mut Vec::new(), 199_999).is_err());
        assert!(copy_limited(&mut big.as_slice(), &mut Vec::new(), 200_000).is_ok());
    }

    const HASH: &str = "a707d2102ce9806d029709e80ac923d99d7cfa8684601485ffb3eab5963c2bc0";

    #[test]
    fn checksum_lines_are_read_strictly() {
        let name = "Margin_0.3.0_universal.dmg";
        assert_eq!(parse_checksum(format!("{HASH}  {name}\n").as_bytes(), name).unwrap(), HASH);
        assert_eq!(parse_checksum(format!("{HASH}  {name}").as_bytes(), name).unwrap(), HASH);
        assert_eq!(parse_checksum(format!("{HASH} *{name}\n").as_bytes(), name).unwrap(), HASH);
        assert_eq!(parse_checksum(format!("{}  {name}\n", HASH.to_uppercase()).as_bytes(), name).unwrap(), HASH);
        assert!(parse_checksum(format!("{HASH}  Margin_0.2.0_universal.dmg\n").as_bytes(), name).unwrap_err().contains("not Margin_0.3.0"));
        assert!(parse_checksum(format!("{HASH}  {name}.zip\n").as_bytes(), name).is_err());
        assert!(parse_checksum(format!("{HASH}  ../{name}\n").as_bytes(), name).is_err());
        for bad in [
            String::new(),
            format!("{HASH} {name}\n"),
            format!("{HASH}\t{name}\n"),
            format!("{}  {name}\n", &HASH[1..]),
            format!("{HASH}0  {name}\n"),
            format!("{}g  {name}\n", &HASH[1..]),
            format!("{HASH}  {name}\r\n"),
            format!("{HASH}  {name}\n{HASH}  {name}\n"),
            format!("{HASH}  {name}\n\n"),
            format!(" {HASH}  {name}\n"),
        ] {
            assert!(parse_checksum(bad.as_bytes(), name).is_err(), "{bad:?}");
        }
        assert!(parse_checksum(&[0xff, 0xfe], name).is_err());
    }

    fn write_plist(app: &Path, id: &str, version: &str) {
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        let mut d = plist::Dictionary::new();
        d.insert("CFBundleIdentifier".into(), id.into());
        d.insert("CFBundleShortVersionString".into(), version.into());
        d.insert("CFBundleExecutable".into(), "margin".into());
        plist::Value::Dictionary(d).to_file_xml(app.join("Contents/Info.plist")).unwrap();
        fs::write(app.join("Contents/MacOS/margin"), format!("binary {version}")).unwrap();
    }

    #[test]
    fn bundle_identity_and_version_must_match() {
        let t = tempfile::tempdir().unwrap();
        let app = t.path().join("Margin.app");
        write_plist(&app, BUNDLE_ID, "0.3.0");
        assert!(check_bundle(&app, v("0.3.0")).is_ok());
        assert!(check_bundle(&app, v("0.3.1")).unwrap_err().contains("says version 0.3.0"));
        write_plist(&app, "com.example.other", "0.3.0");
        assert!(check_bundle(&app, v("0.3.0")).unwrap_err().contains("not Margin"));
        write_plist(&app, "com.jpoirier.margin.evil", "0.3.0");
        assert!(check_bundle(&app, v("0.3.0")).is_err());
        let mut d = plist::Dictionary::new();
        d.insert("CFBundleIdentifier".into(), BUNDLE_ID.into());
        plist::Value::Dictionary(d).to_file_xml(app.join("Contents/Info.plist")).unwrap();
        assert!(check_bundle(&app, v("0.3.0")).unwrap_err().contains("Info.plist"));
        fs::write(app.join("Contents/Info.plist"), "not a plist").unwrap();
        assert!(check_bundle(&app, v("0.3.0")).is_err());
        let real = t.path().join("real.plist");
        fs::rename(app.join("Contents/Info.plist"), &real).unwrap();
        write_plist(&t.path().join("Other.app"), BUNDLE_ID, "0.3.0");
        std::os::unix::fs::symlink(t.path().join("Other.app/Contents/Info.plist"), app.join("Contents/Info.plist")).unwrap();
        assert!(check_bundle(&app, v("0.3.0")).is_err(), "a symlinked Info.plist is not read");
        assert!(check_bundle(&t.path().join("Missing.app"), v("0.3.0")).is_err());
    }

    #[test]
    fn the_volume_must_hold_exactly_one_margin_app() {
        let t = tempfile::tempdir().unwrap();
        let vol = t.path();
        std::os::unix::fs::symlink("/Applications", vol.join("Applications")).unwrap();
        fs::write(vol.join(".DS_Store"), "").unwrap();
        assert!(find_app(vol).is_err(), "no app");
        fs::create_dir(vol.join("Margin.app")).unwrap();
        assert_eq!(find_app(vol).unwrap(), vol.join("Margin.app"));
        fs::create_dir(vol.join("Other.app")).unwrap();
        assert!(find_app(vol).is_err(), "two apps");
        fs::remove_dir(vol.join("Other.app")).unwrap();
        fs::create_dir(vol.join("Margin 2.APP")).unwrap();
        assert!(find_app(vol).is_err(), "a second app in another case");
        fs::remove_dir(vol.join("Margin 2.APP")).unwrap();
        fs::remove_dir(vol.join("Margin.app")).unwrap();
        fs::create_dir(vol.join("Evil.app")).unwrap();
        assert!(find_app(vol).is_err(), "one app with another name");
        fs::remove_dir(vol.join("Evil.app")).unwrap();
        std::os::unix::fs::symlink("/System/Applications/Calculator.app", vol.join("Margin.app")).unwrap();
        assert!(find_app(vol).is_err(), "a symlink named Margin.app");
    }

    #[test]
    fn the_destination_is_the_running_margin_bundle() {
        let t = tempfile::tempdir().unwrap();
        let app = t.path().join("Margin.app");
        write_plist(&app, BUNDLE_ID, "0.2.0");
        let exe = app.join("Contents/MacOS/margin");
        assert_eq!(destination(&exe).unwrap(), fs::canonicalize(&app).unwrap());
        fs::write(t.path().join("margin"), "").unwrap();
        assert!(destination(&t.path().join("margin")).unwrap_err().contains("not running from an app bundle"));
        assert!(destination(&t.path().join("missing")).unwrap_err().contains("Could not find"));
        let plain = t.path().join("bin/Contents/MacOS");
        fs::create_dir_all(&plain).unwrap();
        fs::write(plain.join("margin"), "").unwrap();
        assert!(destination(&plain.join("margin")).is_err(), "not a .app");
        let other = t.path().join("Other.app");
        write_plist(&other, "com.example.other", "1.0.0");
        assert!(destination(&other.join("Contents/MacOS/margin")).unwrap_err().contains("not Margin's bundle"));
        let moved = t.path().join("AppTranslocation/x/Margin.app");
        write_plist(&moved, BUNDLE_ID, "0.2.0");
        assert!(destination(&moved.join("Contents/MacOS/margin")).unwrap_err().contains("Applications folder"));
    }

    #[test]
    fn a_destination_this_account_cannot_write_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("locked");
        let app = dir.join("Margin.app");
        write_plist(&app, BUNDLE_ID, "0.2.0");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let err = destination(&app.join("Contents/MacOS/margin"));
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(err.unwrap_err().contains("cannot write there"));
    }

    /// Serves canned bodies by URL.
    #[derive(Default)]
    struct FakeNet {
        bodies: HashMap<String, Result<Vec<u8>, NetError>>,
        calls: RefCell<Vec<(String, Kind)>>,
    }

    impl Net for FakeNet {
        fn get(&self, url: &str, kind: Kind, limit: u64, out: &mut dyn Write) -> Result<u64, NetError> {
            self.calls.borrow_mut().push((url.to_string(), kind));
            check_url(&Url::parse(url).unwrap(), kind.hosts()).map_err(NetError::Other)?;
            let body = self.bodies.get(url).cloned().unwrap_or(Err(NetError::Status(404)))?;
            copy_limited(&mut body.as_slice(), out, limit).map_err(|e| NetError::Other(e.to_string()))
        }
    }

    /// Stands in for hdiutil, ditto, codesign and xattr: "attaching" copies a prepared volume folder.
    struct FakeTools {
        volume: PathBuf,
        fail: &'static str,
        log: RefCell<Vec<String>>,
    }

    impl FakeTools {
        fn step(&self, name: &str) -> Result<(), String> {
            self.log.borrow_mut().push(name.to_string());
            if self.fail == name { Err(format!("{name} failed")) } else { Ok(()) }
        }
    }

    fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
        let meta = fs::symlink_metadata(from)?;
        if meta.file_type().is_symlink() {
            return std::os::unix::fs::symlink(fs::read_link(from)?, to);
        }
        if meta.is_dir() {
            fs::create_dir(to)?;
            for e in fs::read_dir(from)? {
                let e = e?;
                copy_tree(&e.path(), &to.join(e.file_name()))?;
            }
            return Ok(());
        }
        fs::copy(from, to).map(|_| ())
    }

    impl Tools for FakeTools {
        fn attach(&self, _dmg: &Path, mountpoint: &Path) -> Result<(), String> {
            self.step("attach")?;
            for e in fs::read_dir(&self.volume).unwrap() {
                let e = e.unwrap();
                copy_tree(&e.path(), &mountpoint.join(e.file_name())).unwrap();
            }
            Ok(())
        }
        fn detach(&self, _mountpoint: &Path) -> Result<(), String> {
            self.step("detach")
        }
        fn copy_bundle(&self, from: &Path, to: &Path) -> Result<(), String> {
            self.step("copy")?;
            copy_tree(from, to).map_err(|e| e.to_string())
        }
        fn verify_signature(&self, _app: &Path) -> Result<(), String> {
            self.step("codesign")
        }
        fn clear_quarantine(&self, _app: &Path) -> Result<(), String> {
            self.step("xattr")
        }
    }

    struct Case {
        t: tempfile::TempDir,
        net: FakeNet,
        tools: FakeTools,
        release: Release,
        paths: Paths,
    }

    const DMG_BYTES: &[u8] = b"pretend this is a disk image";

    fn sha256_hex(b: &[u8]) -> String {
        hex(&Sha256::digest(b))
    }

    /// A running "Margin 0.2.0" in `<tmp>/Applications`, a release v0.3.0 whose volume holds Margin 0.3.0.
    fn case(fail: &'static str) -> Case {
        let t = tempfile::tempdir().unwrap();
        let dest = t.path().join("Applications/Margin.app");
        write_plist(&dest, BUNDLE_ID, "0.2.0");
        let volume = t.path().join("volume-src");
        fs::create_dir(&volume).unwrap();
        write_plist(&volume.join("Margin.app"), BUNDLE_ID, "0.3.0");
        std::os::unix::fs::symlink("/Applications", volume.join("Applications")).unwrap();
        let latest = parse_latest(&release_json("v0.3.0", false, false, vec![
            asset("Margin_0.3.0_universal.dmg", "v0.3.0", DMG_BYTES.len() as u64),
            asset("Margin_0.3.0_universal.dmg.sha256", "v0.3.0", 92),
        ]))
        .unwrap();
        let release = select_assets(&latest).unwrap();
        let mut net = FakeNet::default();
        net.bodies.insert(release.dmg.url.clone(), Ok(DMG_BYTES.to_vec()));
        net.bodies.insert(release.sum.url.clone(), Ok(format!("{}  {}\n", sha256_hex(DMG_BYTES), release.dmg.name).into_bytes()));
        let paths = Paths {
            dest,
            previous: t.path().join("state/previous/Margin.app"),
            work_root: t.path().join("cache/release-update"),
        };
        Case { net, tools: FakeTools { volume, fail, log: RefCell::new(vec![]) }, release, paths, t }
    }

    impl Case {
        fn run(&self) -> Result<(), String> {
            install(&self.net, &self.tools, &self.release, &self.paths, &|_| {})
        }
        fn dest_version(&self) -> String {
            fs::read_to_string(self.paths.dest.join("Contents/MacOS/margin")).unwrap()
        }
        fn log(&self) -> Vec<String> {
            self.tools.log.borrow().clone()
        }
        /// Nothing is left of the work or staging folders.
        fn clean(&self) -> bool {
            let work_empty = fs::read_dir(&self.paths.work_root).map(|mut d| d.next().is_none()).unwrap_or(true);
            let staging_left = fs::read_dir(self.t.path().join("Applications")).unwrap().filter_map(Result::ok)
                .any(|e| e.file_name().to_string_lossy().starts_with(".margin-update-"));
            work_empty && !staging_left
        }
    }

    #[test]
    fn an_install_replaces_the_app_and_keeps_the_previous_one() {
        let c = case("");
        fs::create_dir_all(&c.paths.previous).unwrap();
        fs::write(c.paths.previous.join("old"), "an older previous copy").unwrap();
        let phases = RefCell::new(vec![]);
        install(&c.net, &c.tools, &c.release, &c.paths, &|p| phases.borrow_mut().push(p)).unwrap();
        assert_eq!(c.dest_version(), "binary 0.3.0");
        assert_eq!(fs::read_to_string(c.paths.previous.join("Contents/MacOS/margin")).unwrap(), "binary 0.2.0");
        assert!(!c.paths.previous.join("old").exists());
        assert_eq!(c.log(), ["attach", "copy", "detach", "codesign", "xattr"]);
        assert_eq!(*phases.borrow(), [Phase::Downloading, Phase::Verifying, Phase::Installing]);
        assert!(c.clean());
        let calls = c.net.calls.borrow();
        assert_eq!(calls.len(), 2);
        assert!(calls.iter().all(|(_, k)| *k == Kind::Asset));
    }

    /// A failed install leaves the running app as it was, detached and cleaned up.
    fn assert_untouched(c: &Case, err: &str, want: &str) {
        assert!(err.contains(want), "{err}");
        assert_eq!(c.dest_version(), "binary 0.2.0");
        assert!(c.clean(), "work or staging folder left behind");
        let log = c.log();
        if log.iter().any(|s| s == "attach") && c.tools.fail != "attach" {
            assert_eq!(log.iter().filter(|s| *s == "detach").count(), 1, "{log:?}");
        }
    }

    #[test]
    fn a_checksum_mismatch_is_refused_before_mounting() {
        let mut c = case("");
        let url = c.release.sum.url.clone();
        c.net.bodies.insert(url, Ok(format!("{}  {}\n", sha256_hex(b"something else"), c.release.dmg.name).into_bytes()));
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "does not match its checksum");
        assert!(c.log().is_empty(), "nothing was mounted: {:?}", c.log());
    }

    #[test]
    fn a_checksum_for_another_file_is_refused() {
        let mut c = case("");
        let url = c.release.sum.url.clone();
        c.net.bodies.insert(url, Ok(format!("{}  Margin_0.2.0_universal.dmg\n", sha256_hex(DMG_BYTES)).into_bytes()));
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "not Margin_0.3.0_universal.dmg");
        assert!(c.log().is_empty());
    }

    #[test]
    fn a_short_or_missing_download_is_refused() {
        let mut c = case("");
        let url = c.release.dmg.url.clone();
        c.net.bodies.insert(url.clone(), Ok(DMG_BYTES[..5].to_vec()));
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "incomplete");
        c.net.bodies.insert(url, Err(NetError::Status(500)));
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "GitHub answered 500");
        let sum = c.release.sum.url.clone();
        c.net.bodies.remove(&sum);
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "Could not download Margin_0.3.0_universal.dmg.sha256");
    }

    #[test]
    fn a_checksum_file_over_its_size_limit_is_refused() {
        let mut c = case("");
        let url = c.release.sum.url.clone();
        let mut big = format!("{}  {}\n", sha256_hex(DMG_BYTES), c.release.dmg.name).into_bytes();
        big.resize(MAX_SUM_BYTES as usize + 1, b' ');
        c.net.bodies.insert(url, Ok(big));
        assert_untouched(&c, &c.run().unwrap_err(), "Could not download Margin_0.3.0_universal.dmg.sha256");
        assert!(c.log().is_empty());
    }

    #[test]
    fn a_volume_with_the_wrong_app_is_refused_and_detached() {
        let c = case("");
        write_plist(&c.tools.volume.join("Margin.app"), BUNDLE_ID, "0.2.9");
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "says version 0.2.9");
        assert_eq!(c.log(), ["attach", "detach"]);

        let c = case("");
        write_plist(&c.tools.volume.join("Margin.app"), "com.example.other", "0.3.0");
        assert_untouched(&c, &c.run().unwrap_err(), "not Margin");
        assert_eq!(c.log(), ["attach", "detach"]);

        let c = case("");
        write_plist(&c.tools.volume.join("Extra.app"), BUNDLE_ID, "0.3.0");
        assert_untouched(&c, &c.run().unwrap_err(), "exactly one Margin.app");
        assert_eq!(c.log(), ["attach", "detach"]);
    }

    #[test]
    fn every_failing_step_leaves_the_app_untouched_and_detaches() {
        for (step, want) in [("attach", "attach failed"), ("copy", "copy failed"), ("codesign", "codesign failed"), ("xattr", "xattr failed")] {
            let c = case(step);
            let err = c.run().unwrap_err();
            assert_untouched(&c, &err, want);
            let log = c.log();
            let detaches = log.iter().filter(|s| *s == "detach").count();
            assert_eq!(detaches, usize::from(step != "attach"), "{step}: {log:?}");
            assert!(!c.paths.previous.exists(), "{step}");
        }
    }

    #[test]
    fn a_failure_after_the_swap_puts_the_original_back() {
        let c = case("");
        // The previous copy's folder cannot be made: a file is in the way.
        fs::create_dir_all(c.t.path().join("state")).unwrap();
        fs::write(c.t.path().join("state/previous"), "in the way").unwrap();
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "Nothing was changed");
        assert!(fs::read_to_string(c.paths.dest.join("Contents/Info.plist")).unwrap().contains("0.2.0"));
    }

    #[test]
    fn swap_in_exchanges_and_restores() {
        let t = tempfile::tempdir().unwrap();
        let tools = FakeTools { volume: t.path().into(), fail: "", log: RefCell::new(vec![]) };
        let dest = t.path().join("Margin.app");
        let staged = t.path().join("stage/Margin.app");
        write_plist(&dest, BUNDLE_ID, "1.0.0");
        write_plist(&staged, BUNDLE_ID, "2.0.0");
        let prev = t.path().join("prev/Margin.app");
        swap_in(&staged, &dest, &prev, &tools).unwrap();
        assert_eq!(fs::read_to_string(dest.join("Contents/MacOS/margin")).unwrap(), "binary 2.0.0");
        assert_eq!(fs::read_to_string(prev.join("Contents/MacOS/margin")).unwrap(), "binary 1.0.0");
        assert!(!staged.exists());

        // Nothing to swap with: refused, the app stays.
        let Err(Swap::Restored(err)) = swap_in(&t.path().join("missing.app"), &dest, &prev, &tools) else { panic!() };
        assert!(err.contains("Nothing was changed"), "{err}");
        assert_eq!(fs::read_to_string(dest.join("Contents/MacOS/margin")).unwrap(), "binary 2.0.0");
    }

    fn fake_api(json: Vec<u8>) -> FakeNet {
        let mut net = FakeNet::default();
        net.bodies.insert(API_URL.to_string(), Ok(json));
        net
    }

    #[test]
    fn check_reports_newer_and_up_to_date() {
        let net = fake_api(good_json("v0.3.0"));
        let c = check(&net, v("0.2.0")).unwrap();
        assert_eq!(c, Check { current: "0.2.0".into(), latest: "0.3.0".into(), newer: true, tag: "v0.3.0".into(),
            notes_url: "https://github.com/jpoirier-nfit/margin/releases/tag/v0.3.0".into() });
        assert_eq!(net.calls.borrow()[0], (API_URL.to_string(), Kind::Api));
        assert!(!check(&net, v("0.3.0")).unwrap().newer);
        assert!(!check(&net, v("0.4.0")).unwrap().newer);
        assert!(newer_release(&net, v("0.3.0")).unwrap_err().contains("up to date"));
        assert_eq!(newer_release(&net, v("0.2.9")).unwrap().tag, "v0.3.0");
    }

    #[test]
    fn check_refuses_a_newer_release_it_cannot_install_but_not_an_older_one() {
        let net = fake_api(release_json("v0.3.0", false, false, vec![]));
        assert!(check(&net, v("0.2.0")).unwrap_err().contains("has no"));
        assert!(!check(&net, v("0.3.0")).unwrap().newer);
    }

    #[test]
    fn check_explains_api_failures() {
        assert!(check(&FakeNet::default(), v("0.2.0")).unwrap_err().contains("No release"));
        let mut net = FakeNet::default();
        net.bodies.insert(API_URL.to_string(), Err(NetError::Status(403)));
        assert!(check(&net, v("0.2.0")).unwrap_err().contains("limiting"));
        net.bodies.insert(API_URL.to_string(), Err(NetError::Other("timed out".into())));
        assert!(check(&net, v("0.2.0")).unwrap_err().contains("timed out"));
        let big = vec![b' '; MAX_API_BYTES as usize + 1];
        assert!(check(&fake_api(big), v("0.2.0")).is_err());
    }
}
