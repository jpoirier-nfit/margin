//! Updating a downloaded copy of Margin from the latest published GitHub release.
//!
//! The release is read from GitHub's API without a token first; when GitHub refuses that (a private
//! repository answers 404), the owner's signed-in `gh` makes the same request (`Fallback`). Either
//! way, its .dmg is checked against the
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
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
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

/// Tries `anon`, the request without a token, first; only when GitHub refuses it (401, 403 or 404, as
/// for a private repository) does it ask `signed_in`, the owner's `gh`. What either returns goes through
/// the same checks: `install` verifies the checksum, the bundle and its code signature whichever answered.
pub struct Fallback<A, B> {
    pub anon: A,
    pub signed_in: B,
}

impl<A: Net, B: Net> Net for Fallback<A, B> {
    fn get(&self, url: &str, kind: Kind, limit: u64, out: &mut dyn Write) -> Result<u64, NetError> {
        match self.anon.get(url, kind, limit, out) {
            // A status comes before any body, so `out` is still empty here.
            Err(NetError::Status(code @ (401 | 403 | 404))) => self.signed_in.get(url, kind, limit, out).map_err(|e| match e {
                NetError::Other(msg) => NetError::Other(format!("GitHub answered {code} without a sign-in, and {msg}")),
                status => status,
            }),
            other => other,
        }
    }
}

pub const GH_MISSING: &str = "the GitHub CLI (gh) was not found in /opt/homebrew/bin or /usr/local/bin. \
                              Install it with Homebrew and run gh auth login in Terminal, then try again";
pub const GH_SIGNED_OUT: &str = "the GitHub CLI (gh) is not signed in. Run gh auth login in Terminal, then try again";

/// The `gh` arguments that fetch `url` signed in: the latest-release API call, or `gh release download`
/// of one of a release's two files to standard output. Any other URL is refused, so `gh` only ever runs
/// in one of these two forms, with a tag and file name of the strict shapes `select_assets` accepts.
pub fn gh_args(url: &str, kind: Kind) -> Result<Vec<String>, NetError> {
    let refuse = || NetError::Other("Margin does not ask gh for that address".into());
    match kind {
        Kind::Api if url == API_URL => Ok(vec!["api".into(), format!("repos/{REPO}/releases/latest")]),
        Kind::Asset => {
            let prefix = format!("https://github.com/{REPO}/releases/download/");
            let rest = url.strip_prefix(prefix.as_str()).ok_or_else(refuse)?;
            let (tag, name) = rest.split_once('/').ok_or_else(refuse)?;
            let version = Version::parse_tag(tag).ok_or_else(refuse)?;
            let dmg = dmg_name(version);
            let sum = format!("{dmg}.sha256");
            if name != dmg.as_str() && name != sum.as_str() {
                return Err(refuse());
            }
            Ok(["release", "download", tag, "--repo", REPO, "--pattern", name, "--output", "-"].map(String::from).to_vec())
        }
        Kind::Api => Err(refuse()),
    }
}

/// What a failed `gh` run means, from its standard error: a missing release or file is a 404, a
/// signed-out `gh` says so, anything else is told as gh said it.
pub fn gh_failure(stderr: &str) -> NetError {
    let s = stderr.trim();
    if s.contains("HTTP 404") || s.contains("release not found") || s.contains("no assets match") {
        NetError::Status(404)
    } else if s.contains("gh auth login") || s.contains("not logged in") {
        NetError::Other(GH_SIGNED_OUT.into())
    } else {
        NetError::Other(format!("gh failed: {}", s.chars().take(300).collect::<String>()))
    }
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
    /// Mount points at or below `dir`.
    fn mounts_under(&self, dir: &Path) -> Vec<PathBuf>;
    /// Swaps two paths in one rename (`renamex_np(RENAME_SWAP)`); both must exist on one volume.
    fn exchange(&self, a: &Path, b: &Path) -> io::Result<()> {
        exchange(a, b)
    }
}

/// What one request in a redirect chain got back.
pub enum Answer<B> {
    Redirect(Option<String>),
    Body(B),
    Status(u16),
}

/// Sends `send` to `start` and to each redirect it is given, at most `MAX_REDIRECTS` of them, every URL
/// checked against `kind`'s hosts first. Resolves to the first body.
pub fn follow<B>(start: &str, kind: Kind, mut send: impl FnMut(&Url) -> Result<Answer<B>, NetError>) -> Result<B, NetError> {
    let mut url = Url::parse(start).map_err(|e| NetError::Other(e.to_string()))?;
    check_url(&url, kind.hosts()).map_err(NetError::Other)?;
    for _ in 0..=MAX_REDIRECTS {
        match send(&url)? {
            Answer::Redirect(location) => url = check_redirect(&url, location.as_deref(), kind.hosts()).map_err(NetError::Other)?,
            Answer::Body(b) => return Ok(b),
            Answer::Status(code) => return Err(NetError::Status(code)),
        }
    }
    Err(NetError::Other("GitHub redirected too many times".into()))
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
    refuse_location(&bundle)?;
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

/// A bundle under `/Volumes/` (a mounted .dmg or another disk) or run through App Translocation is not
/// replaced.
fn refuse_location(bundle: &Path) -> Result<(), String> {
    let text = bundle.to_string_lossy();
    if text.contains("/AppTranslocation/") || text.starts_with("/Volumes/") {
        return Err("Move Margin to your Applications folder and open it from there, then check again.".into());
    }
    Ok(())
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
    /// `latest` is installed already and runs after a restart.
    pub restart_pending: bool,
}

/// An install this process finished: the bundle it replaced and the version now in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    pub dest: PathBuf,
    pub version: Version,
}

/// The release installs of this process: one at a time, and none after one finished, because the
/// running code still says the old version until a restart.
#[derive(Debug)]
pub struct Session {
    installing: AtomicBool,
    installed: Mutex<Option<Installed>>,
}

/// Held while an install runs; dropping it lets another start.
#[derive(Debug)]
pub struct Ticket<'a>(&'a Session);

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        self.0.installing.store(false, Ordering::SeqCst);
    }
}

impl Session {
    pub const fn new() -> Session {
        Session { installing: AtomicBool::new(false), installed: Mutex::new(None) }
    }

    pub fn installed(&self) -> Option<Installed> {
        self.installed.lock().map(|g| g.clone()).unwrap_or(None)
    }

    pub fn begin(&self) -> Result<Ticket<'_>, String> {
        if let Some(i) = self.installed() {
            return Err(format!("Margin {} is installed. Restart Margin to use it.", i.version));
        }
        if self.installing.swap(true, Ordering::SeqCst) {
            return Err("An update is already being installed.".into());
        }
        Ok(Ticket(self))
    }

    pub fn finish(&self, _ticket: &Ticket<'_>, installed: Installed) {
        if let Ok(mut g) = self.installed.lock() {
            *g = Some(installed);
        }
    }
}

/// Compares the latest published release with `current`. A newer release must also be installable.
/// Once this process installed a release, it reports that one, waiting for a restart, without asking GitHub.
pub fn check(session: &Session, net: &dyn Net, current: Version) -> Result<Check, String> {
    if let Some(i) = session.installed() {
        let tag = format!("v{}", i.version);
        return Ok(Check {
            current: current.to_string(),
            latest: i.version.to_string(),
            newer: false,
            notes_url: notes_url(&tag),
            tag,
            restart_pending: true,
        });
    }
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
        restart_pending: false,
    })
}

/// The latest release, refused unless it is still the `confirmed` tag the owner agreed to install, newer
/// than `current` and installable.
pub fn confirmed_release(net: &dyn Net, current: Version, confirmed: &str) -> Result<Release, String> {
    let wanted = Version::parse_tag(confirmed).ok_or("That is not a release tag.")?;
    let latest = fetch_latest(net)?;
    if latest.tag != confirmed {
        return Err(if latest.version > wanted {
            "A newer release was published since you checked. Check for update again.".into()
        } else {
            format!("{confirmed} is no longer the latest published release. Check for update again.")
        });
    }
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

/// Downloads, verifies and installs `release` over `paths.dest`, holding the work root's lock. On an
/// error `paths.dest` is what it was, the image is detached and the work and staging folders are gone,
/// with one exception: when the new copy is in place, the old one cannot be kept as the previous copy
/// and the swap back fails too (`Swap::Stranded`), the new version stays and the staging folder is kept,
/// holding the copy that was running; the next install removes it.
pub fn install(net: &dyn Net, tools: &dyn Tools, release: &Release, paths: &Paths, progress: &dyn Fn(Phase)) -> Result<(), String> {
    let _lock = lock_work_root(&paths.work_root)?;
    sweep(tools, paths);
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
    net.get(&release.dmg.url, Kind::Asset, MAX_DMG_BYTES, &mut hashing)
        .map_err(|e| format!("Could not download {}: {e}.", release.dmg.name))?;
    let got = hex(&hashing.hash.finalize());
    let written = hashing.written;
    file.sync_all().map_err(|e| format!("Could not save the download: {e}."))?;
    drop(file);

    progress(Phase::Verifying);
    if written != release.dmg.size {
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
    fs::create_dir(&staging).map_err(|e| refused_or(&e, "Could not stage the new version next to the app"))?;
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

const LOCK_FILE: &str = ".lock";
const STAGING_PREFIX: &str = ".margin-update-";

/// Takes an exclusive lock on `work_root/.lock`, held until the file is dropped, so two copies of
/// Margin never install at once. It tries for about a second, not longer: a process forked by another
/// thread (git started with its own PATH is forked, then exec'd) briefly holds a copy of the descriptor,
/// while another install holds the lock for minutes.
pub fn lock_work_root(work_root: &Path) -> Result<File, String> {
    use std::os::fd::AsRawFd;
    fs::create_dir_all(work_root).map_err(|e| format!("Could not make a download folder: {e}."))?;
    let file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(work_root.join(LOCK_FILE))
        .map_err(|e| format!("Could not make a download folder: {e}."))?;
    for _ in 0..20 {
        // SAFETY: a valid open descriptor owned by `file`.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Ok(file);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Err("Another copy of Margin is installing an update.".into())
}

/// A staging folder this module names: `.margin-update-<pid>-<nanos>`.
fn is_staging_name(name: &str) -> bool {
    name.strip_prefix(STAGING_PREFIX)
        .and_then(|rest| rest.split_once('-'))
        .is_some_and(|(a, b)| [a, b].iter().all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit())))
}

/// Removes what an install that did not finish left: images still mounted under the work root are
/// detached first, then everything there but the lock goes, then staging folders next to the app.
/// Runs only under `lock_work_root`.
fn sweep(tools: &dyn Tools, paths: &Paths) {
    for m in tools.mounts_under(&paths.work_root) {
        let _ = tools.detach(&m);
    }
    if let Ok(entries) = fs::read_dir(&paths.work_root) {
        for e in entries.filter_map(Result::ok).filter(|e| e.file_name() != LOCK_FILE) {
            remove_any(&e.path());
        }
    }
    if let Some(Ok(entries)) = paths.dest.parent().map(fs::read_dir) {
        for e in entries.filter_map(Result::ok).filter(|e| is_staging_name(&e.file_name().to_string_lossy())) {
            remove_any(&e.path());
        }
    }
}

/// Removes a folder, file or symlink without following a symlink.
fn remove_any(p: &Path) {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => drop(fs::remove_dir_all(p)),
        Ok(_) => drop(fs::remove_file(p)),
        Err(_) => {}
    }
}

/// An error moving the app: macOS's App Management protection gets its own explanation.
fn refused_or(e: &io::Error, what: &str) -> String {
    if e.kind() == io::ErrorKind::PermissionDenied {
        "macOS did not let Margin replace itself. Allow Margin under System Settings > Privacy & Security > \
         App Management and try again, or install the new version from the .dmg by hand. Nothing was changed."
            .into()
    } else {
        format!("{what}: {e}. Nothing was changed.")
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
    tools.exchange(staged, dest).map_err(|e| Swap::Restored(refused_or(&e, "Could not put the new version in place")))?;
    // `staged` now holds the copy that was running.
    if let Err(e) = keep_previous(staged, previous, tools) {
        return Err(match tools.exchange(staged, dest) {
            Ok(()) => Swap::Restored(format!("Could not keep the current version as the previous one: {e}. Nothing was changed.")),
            Err(back) => Swap::Stranded(format!(
                "Could not keep the current version ({e}) or put it back ({back}). It is at {}.",
                staged.display()
            )),
        });
    }
    Ok(())
}

/// Moves `old` to `previous`. Whatever was at `previous` (a folder, a file or a symlink, never followed)
/// is moved aside first and removed only once `old` is in place; when the move fails it is put back.
/// Across volumes it copies instead and leaves `old` for the caller to remove.
fn keep_previous(old: &Path, previous: &Path, tools: &dyn Tools) -> Result<(), String> {
    let parent = previous.parent().ok_or("no folder for the previous version")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let aside = parent.join(format!(".previous-{}", unique()));
    let had = fs::symlink_metadata(previous).is_ok();
    if had {
        fs::rename(previous, &aside).map_err(|e| e.to_string())?;
    }
    let moved = match fs::rename(old, previous) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => tools.copy_bundle(old, previous).inspect_err(|_| remove_any(previous)),
        Err(e) => Err(e.to_string()),
    };
    if had {
        match moved {
            Ok(()) => remove_any(&aside),
            Err(_) => drop(fs::rename(&aside, previous)),
        }
    }
    moved
}

/// Swaps two paths in one `renamex_np(RENAME_SWAP)`; both must exist on one volume.
pub fn exchange(a: &Path, b: &Path) -> io::Result<()> {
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
        /// Mount points `mounts_under` reports.
        mounts: RefCell<Vec<PathBuf>>,
        /// The copy changes the bundle's version, as an unfaithful copy would.
        unfaithful: bool,
        exchanges: std::cell::Cell<usize>,
    }

    impl FakeTools {
        fn new(volume: PathBuf, fail: &'static str) -> FakeTools {
            FakeTools { volume, fail, log: RefCell::new(vec![]), mounts: RefCell::new(vec![]), unfaithful: false, exchanges: 0.into() }
        }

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
            copy_tree(from, to).map_err(|e| e.to_string())?;
            if self.unfaithful {
                write_plist(to, BUNDLE_ID, "0.2.9");
            }
            Ok(())
        }
        fn verify_signature(&self, _app: &Path) -> Result<(), String> {
            self.step("codesign")
        }
        fn clear_quarantine(&self, _app: &Path) -> Result<(), String> {
            self.step("xattr")
        }
        fn mounts_under(&self, dir: &Path) -> Vec<PathBuf> {
            self.mounts.borrow().iter().filter(|m| m.starts_with(dir)).cloned().collect()
        }
        /// `fail` "exchange1" refuses the first exchange as App Management would; "exchange2" fails the second.
        fn exchange(&self, a: &Path, b: &Path) -> io::Result<()> {
            let n = self.exchanges.get() + 1;
            self.exchanges.set(n);
            match (self.fail, n) {
                ("exchange1", 1) => Err(io::Error::from_raw_os_error(libc::EPERM)),
                ("exchange2", 2) => Err(io::Error::other("second exchange failed")),
                _ => exchange(a, b),
            }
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
        Case { net, tools: FakeTools::new(volume, fail), release, paths, t }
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
            let work_empty = fs::read_dir(&self.paths.work_root).map(|d| d.filter_map(Result::ok).all(|e| e.file_name() == LOCK_FILE)).unwrap_or(true);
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
        let tools = FakeTools::new(t.path().into(), "");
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
        let s = Session::new();
        let c = check(&s, &net, v("0.2.0")).unwrap();
        assert_eq!(c, Check { current: "0.2.0".into(), latest: "0.3.0".into(), newer: true, tag: "v0.3.0".into(),
            notes_url: "https://github.com/jpoirier-nfit/margin/releases/tag/v0.3.0".into(), restart_pending: false });
        assert_eq!(net.calls.borrow()[0], (API_URL.to_string(), Kind::Api));
        assert!(!check(&s, &net, v("0.3.0")).unwrap().newer);
        assert!(!check(&s, &net, v("0.4.0")).unwrap().newer);
    }

    #[test]
    fn an_install_needs_the_tag_the_owner_confirmed() {
        let net = fake_api(good_json("v0.3.0"));
        assert_eq!(confirmed_release(&net, v("0.2.9"), "v0.3.0").unwrap().tag, "v0.3.0");
        assert!(confirmed_release(&net, v("0.3.0"), "v0.3.0").unwrap_err().contains("up to date"));
        assert!(confirmed_release(&net, v("0.2.0"), "v0.2.5").unwrap_err().contains("A newer release was published"));
        assert!(confirmed_release(&net, v("0.2.0"), "v0.4.0").unwrap_err().contains("no longer the latest"));
        for bad in ["0.3.0", "v0.3", "v0.3.0/../../x", "https://evil.example/a.dmg", ""] {
            assert!(confirmed_release(&net, v("0.2.0"), bad).unwrap_err().contains("not a release tag"), "{bad}");
        }
    }

    #[test]
    fn after_an_install_check_reports_the_restart_and_another_install_is_refused() {
        let s = Session::new();
        let t = s.begin().unwrap();
        assert!(s.begin().unwrap_err().contains("already being installed"), "the guard holds while one runs");
        s.finish(&t, Installed { dest: "/A/Margin.app".into(), version: v("0.3.0") });
        drop(t);
        assert!(s.begin().unwrap_err().contains("Margin 0.3.0 is installed. Restart"));
        let net = fake_api(good_json("v0.4.0"));
        let c = check(&s, &net, v("0.2.0")).unwrap();
        assert!(c.restart_pending && !c.newer);
        assert_eq!((c.latest.as_str(), c.tag.as_str()), ("0.3.0", "v0.3.0"));
        assert!(net.calls.borrow().is_empty(), "GitHub is not asked again");
    }

    #[test]
    fn a_finished_or_failed_run_releases_the_guard() {
        let s = Session::new();
        drop(s.begin().unwrap());
        assert!(s.begin().is_ok(), "a run that ended without installing lets another start");
        assert_eq!(s.installed(), None);
    }

    #[test]
    fn check_refuses_a_newer_release_it_cannot_install_but_not_an_older_one() {
        let net = fake_api(release_json("v0.3.0", false, false, vec![]));
        let s = Session::new();
        assert!(check(&s, &net, v("0.2.0")).unwrap_err().contains("has no"));
        assert!(!check(&s, &net, v("0.3.0")).unwrap().newer);
    }

    #[test]
    fn check_explains_api_failures() {
        let s = Session::new();
        let check = |net: &FakeNet, cur| check(&s, net, cur);
        assert!(check(&FakeNet::default(), v("0.2.0")).unwrap_err().contains("No release"));
        let mut net = FakeNet::default();
        net.bodies.insert(API_URL.to_string(), Err(NetError::Status(403)));
        assert!(check(&net, v("0.2.0")).unwrap_err().contains("limiting"));
        net.bodies.insert(API_URL.to_string(), Err(NetError::Other("timed out".into())));
        assert!(check(&net, v("0.2.0")).unwrap_err().contains("timed out"));
        let big = vec![b' '; MAX_API_BYTES as usize + 1];
        assert!(check(&fake_api(big), v("0.2.0")).is_err());
    }

    #[test]
    fn check_tries_without_a_token_first_and_asks_gh_only_when_refused() {
        let s = Session::new();
        // Public: gh is never asked.
        let public = Fallback { anon: fake_api(good_json("v0.3.0")), signed_in: FakeNet::default() };
        assert!(check(&s, &public, v("0.2.0")).unwrap().newer);
        assert!(public.signed_in.calls.borrow().is_empty());
        // Private: GitHub refuses the request without a token, gh answers.
        for code in [401, 403, 404] {
            let mut anon = FakeNet::default();
            anon.bodies.insert(API_URL.to_string(), Err(NetError::Status(code)));
            let private = Fallback { anon, signed_in: fake_api(good_json("v0.3.0")) };
            assert!(check(&s, &private, v("0.2.0")).unwrap().newer, "{code}");
            assert_eq!(private.anon.calls.borrow().len(), 1);
            assert_eq!(private.signed_in.calls.borrow().len(), 1);
        }
        // Other failures are not retried through gh.
        for e in [NetError::Status(500), NetError::Other("timed out".into())] {
            let mut anon = FakeNet::default();
            anon.bodies.insert(API_URL.to_string(), Err(e));
            let net = Fallback { anon, signed_in: fake_api(good_json("v0.3.0")) };
            assert!(check(&s, &net, v("0.2.0")).is_err());
            assert!(net.signed_in.calls.borrow().is_empty());
        }
        // Neither has a release: still "no release".
        let none = Fallback { anon: FakeNet::default(), signed_in: FakeNet::default() };
        assert!(check(&s, &none, v("0.2.0")).unwrap_err().contains("No release"));
    }

    #[test]
    fn a_missing_or_signed_out_gh_says_what_to_do() {
        let s = Session::new();
        for (msg, want) in [(GH_MISSING, "was not found"), (GH_SIGNED_OUT, "not signed in")] {
            let mut gh = FakeNet::default();
            gh.bodies.insert(API_URL.to_string(), Err(NetError::Other(msg.into())));
            let err = check(&s, &Fallback { anon: FakeNet::default(), signed_in: gh }, v("0.2.0")).unwrap_err();
            assert!(err.contains("GitHub answered 404 without a sign-in") && err.contains(want) && err.contains("gh auth login"), "{err}");
        }
    }

    fn private(c: &Case) -> Fallback<FakeNet, FakeNet> {
        Fallback { anon: FakeNet::default(), signed_in: FakeNet { bodies: c.net.bodies.clone(), ..FakeNet::default() } }
    }

    #[test]
    fn an_install_through_gh_is_verified_the_same_way() {
        let c = case("");
        let net = private(&c);
        install(&net, &c.tools, &c.release, &c.paths, &|_| {}).unwrap();
        assert_eq!(c.dest_version(), "binary 0.3.0");
        assert_eq!(c.log(), ["attach", "copy", "detach", "codesign", "xattr"]);
        assert_eq!((net.anon.calls.borrow().len(), net.signed_in.calls.borrow().len()), (2, 2));
        assert!(c.clean());

        let mut c = case("");
        let url = c.release.sum.url.clone();
        c.net.bodies.insert(url, Ok(format!("{}  {}\n", sha256_hex(b"something else"), c.release.dmg.name).into_bytes()));
        let err = install(&private(&c), &c.tools, &c.release, &c.paths, &|_| {}).unwrap_err();
        assert_untouched(&c, &err, "does not match its checksum");
        assert!(c.log().is_empty());

        let c = case("codesign");
        let err = install(&private(&c), &c.tools, &c.release, &c.paths, &|_| {}).unwrap_err();
        assert_untouched(&c, &err, "codesign failed");
    }

    #[test]
    fn gh_runs_only_in_its_two_fixed_forms() {
        assert_eq!(gh_args(API_URL, Kind::Api).unwrap(), ["api", "repos/jpoirier-nfit/margin/releases/latest"]);
        for name in ["Margin_0.3.0_universal.dmg", "Margin_0.3.0_universal.dmg.sha256"] {
            assert_eq!(gh_args(&download_url("v0.3.0", name), Kind::Asset).unwrap(),
                ["release", "download", "v0.3.0", "--repo", REPO, "--pattern", name, "--output", "-"]);
        }
        for (url, kind) in [
            (API_URL.to_string(), Kind::Asset),
            (download_url("v0.3.0", "Margin_0.3.0_universal.dmg"), Kind::Api),
            ("https://api.github.com/repos/jpoirier-nfit/margin/releases".to_string(), Kind::Api),
            (download_url("v0.3.0", "Margin_0.3.1_universal.dmg"), Kind::Asset),
            (download_url("v0.3.0", "Margin_0.3.0_universal.app.tar.gz"), Kind::Asset),
            (download_url("v0.3.0", "*"), Kind::Asset),
            (download_url("v0.3.0", "../Margin_0.3.0_universal.dmg"), Kind::Asset),
            (download_url("v0.3.0", "x/Margin_0.3.0_universal.dmg"), Kind::Asset),
            (download_url("0.3.0", "Margin_0.3.0_universal.dmg"), Kind::Asset),
            (download_url("--repo", "Margin_0.3.0_universal.dmg"), Kind::Asset),
            ("https://github.com/someone/margin/releases/download/v0.3.0/Margin_0.3.0_universal.dmg".to_string(), Kind::Asset),
            ("https://evil.example/x".to_string(), Kind::Asset),
        ] {
            assert!(gh_args(&url, kind).is_err(), "{url} {kind:?}");
        }
    }

    #[test]
    fn gh_failures_are_read() {
        assert_eq!(gh_failure("gh: Not Found (HTTP 404)\n"), NetError::Status(404));
        assert_eq!(gh_failure("release not found"), NetError::Status(404));
        assert_eq!(gh_failure("no assets match the file pattern"), NetError::Status(404));
        assert_eq!(gh_failure("To get started with GitHub CLI, please run:  gh auth login"), NetError::Other(GH_SIGNED_OUT.into()));
        assert_eq!(gh_failure(" boom \n"), NetError::Other("gh failed: boom".into()));
    }

    #[test]
    fn redirects_are_followed_at_most_max_redirects_times() {
        let start = "https://github.com/jpoirier-nfit/margin/releases/download/v1.0.0/a.dmg";
        let run = |redirects: usize| {
            let mut n = 0;
            let r = follow(start, Kind::Asset, |_| {
                n += 1;
                Ok(if n <= redirects { Answer::Redirect(Some(format!("/hop/{n}"))) } else { Answer::Body(n) })
            });
            (r, n)
        };
        assert_eq!(run(0), (Ok(1), 1));
        assert_eq!(run(MAX_REDIRECTS), (Ok(MAX_REDIRECTS + 1), MAX_REDIRECTS + 1));
        let (r, n) = run(MAX_REDIRECTS + 1);
        assert_eq!(n, MAX_REDIRECTS + 1);
        assert!(matches!(r, Err(NetError::Other(m)) if m.contains("too many")));
        assert_eq!(follow::<()>(start, Kind::Asset, |_| Ok(Answer::Status(404))), Err(NetError::Status(404)));
        let mut seen = vec![];
        let r = follow::<()>(start, Kind::Asset, |u| {
            seen.push(u.to_string());
            Ok(Answer::Redirect(Some("https://evil.example/x".into())))
        });
        assert!(r.is_err() && seen.len() == 1, "a redirect off the allowed hosts is never requested");
        assert!(follow::<()>("http://github.com/x", Kind::Asset, |_| panic!("not sent")).is_err());
    }

    #[test]
    fn a_second_lock_on_the_work_root_is_refused_until_the_first_is_dropped() {
        let t = tempfile::tempdir().unwrap();
        let first = lock_work_root(t.path()).unwrap();
        assert!(lock_work_root(t.path()).unwrap_err().contains("Another copy of Margin"));
        drop(first);
        assert!(lock_work_root(t.path()).is_ok());
    }

    #[test]
    fn an_install_waits_for_no_one_while_another_holds_the_lock() {
        let c = case("");
        let held = lock_work_root(&c.paths.work_root).unwrap();
        fs::create_dir_all(c.paths.work_root.join("1-2")).unwrap();
        let err = c.run().unwrap_err();
        assert!(err.contains("Another copy"), "{err}");
        assert!(c.paths.work_root.join("1-2").exists(), "nothing is swept without the lock");
        assert_eq!(c.dest_version(), "binary 0.2.0");
        drop(held);
        c.run().unwrap();
    }

    #[test]
    fn leftovers_are_swept_and_mounts_under_the_work_root_detached_first() {
        let c = case("");
        let old = c.paths.work_root.join("111-222");
        fs::create_dir_all(old.join("volume")).unwrap();
        fs::write(old.join("Margin_0.3.0_universal.dmg"), "old").unwrap();
        c.tools.mounts.borrow_mut().push(old.join("volume"));
        c.tools.mounts.borrow_mut().push(c.t.path().join("elsewhere/volume"));
        let apps = c.t.path().join("Applications");
        fs::create_dir_all(apps.join(".margin-update-1-2/Margin.app")).unwrap();
        std::os::unix::fs::symlink(c.t.path().join("keepme"), apps.join(".margin-update-3-4")).unwrap();
        fs::create_dir(c.t.path().join("keepme")).unwrap();
        for keep in [".margin-update-x", ".margin-update-1-", ".margin-update-1-2-3", "Other.app", ".margin-update"] {
            fs::create_dir(apps.join(keep)).unwrap();
        }
        c.run().unwrap();
        let log = c.log();
        assert_eq!(log[0], "detach", "the old mount is detached before anything is removed: {log:?}");
        assert_eq!(log.iter().filter(|s| *s == "detach").count(), 2, "only mounts under the work root: {log:?}");
        assert!(!old.exists());
        assert!(!apps.join(".margin-update-1-2").exists());
        assert!(fs::symlink_metadata(apps.join(".margin-update-3-4")).is_err(), "a symlink is removed itself");
        assert!(c.t.path().join("keepme").exists(), "and not followed");
        for keep in [".margin-update-x", ".margin-update-1-", ".margin-update-1-2-3", "Other.app", ".margin-update"] {
            assert!(apps.join(keep).exists(), "{keep}");
        }
        assert!(c.paths.work_root.join(LOCK_FILE).exists());
    }

    #[test]
    fn staging_names_are_only_ours() {
        assert!(is_staging_name(".margin-update-123-456"));
        for n in [".margin-update-", ".margin-update-1", ".margin-update-a-1", ".margin-update-1-2-3", "margin-update-1-2", ".margin-update--1"] {
            assert!(!is_staging_name(n), "{n}");
        }
    }

    #[test]
    fn a_bundle_on_another_volume_or_translocated_is_refused() {
        for p in ["/Volumes/Margin/Margin.app", "/Volumes/External/Apps/Margin.app",
            "/private/var/folders/x/AppTranslocation/ABC/d/Margin.app"] {
            assert!(refuse_location(Path::new(p)).unwrap_err().contains("Applications folder"), "{p}");
        }
        assert!(refuse_location(Path::new("/Applications/Margin.app")).is_ok());
        assert!(refuse_location(Path::new("/Users/me/Applications/Margin.app")).is_ok());
        assert!(refuse_location(Path::new("/Users/me/Volumes/Margin.app")).is_ok());
    }

    #[test]
    fn an_unfaithful_copy_is_caught_before_the_swap() {
        let mut c = case("");
        c.tools.unfaithful = true;
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "says version 0.2.9");
        assert_eq!(c.log(), ["attach", "copy", "detach"]);
    }

    #[test]
    fn app_management_refusing_the_swap_says_what_to_allow() {
        let c = case("exchange1");
        let err = c.run().unwrap_err();
        assert_untouched(&c, &err, "System Settings > Privacy & Security > App Management");
        assert!(err.contains("Nothing was changed"));
        assert!(!c.paths.previous.exists());
        assert!(refused_or(&io::Error::from_raw_os_error(libc::EACCES), "x").contains("App Management"));
        assert_eq!(refused_or(&io::Error::from_raw_os_error(libc::ENOSPC), "Could not x"),
            format!("Could not x: {}. Nothing was changed.", io::Error::from_raw_os_error(libc::ENOSPC)));
    }

    #[test]
    fn a_stranded_swap_keeps_the_staging_folder_with_the_original() {
        let c = case("exchange2");
        fs::create_dir_all(c.t.path().join("state")).unwrap();
        fs::write(c.t.path().join("state/previous"), "in the way").unwrap();
        let err = c.run().unwrap_err();
        assert!(err.contains("or put it back") && err.contains("It is at"), "{err}");
        assert_eq!(c.dest_version(), "binary 0.3.0", "the new version stays in place");
        let staging: Vec<_> = fs::read_dir(c.t.path().join("Applications")).unwrap().filter_map(Result::ok)
            .filter(|e| is_staging_name(&e.file_name().to_string_lossy())).collect();
        assert_eq!(staging.len(), 1, "the staging folder is kept");
        assert_eq!(fs::read_to_string(staging[0].path().join("Margin.app/Contents/MacOS/margin")).unwrap(), "binary 0.2.0");
    }

    #[test]
    fn the_old_previous_copy_survives_a_failed_move_and_goes_after_a_good_one() {
        let t = tempfile::tempdir().unwrap();
        let tools = FakeTools::new(t.path().into(), "");
        let prev = t.path().join("state/previous/Margin.app");
        write_plist(&prev, BUNDLE_ID, "0.1.0");
        // Nothing to move: the old previous copy is put back.
        assert!(keep_previous(&t.path().join("missing.app"), &prev, &tools).is_err());
        assert_eq!(fs::read_to_string(prev.join("Contents/MacOS/margin")).unwrap(), "binary 0.1.0");
        let old = t.path().join("old/Margin.app");
        write_plist(&old, BUNDLE_ID, "0.2.0");
        keep_previous(&old, &prev, &tools).unwrap();
        assert_eq!(fs::read_to_string(prev.join("Contents/MacOS/margin")).unwrap(), "binary 0.2.0");
        let left: Vec<_> = fs::read_dir(prev.parent().unwrap()).unwrap().filter_map(Result::ok).map(|e| e.file_name()).collect();
        assert_eq!(left, ["Margin.app"], "the aside copy is gone");
    }

    #[test]
    fn a_file_or_symlink_at_the_previous_path_is_replaced_without_following_it() {
        let t = tempfile::tempdir().unwrap();
        let tools = FakeTools::new(t.path().into(), "");
        let prev = t.path().join("state/previous/Margin.app");
        fs::create_dir_all(prev.parent().unwrap()).unwrap();
        fs::write(&prev, "a file").unwrap();
        let old = t.path().join("a/Margin.app");
        write_plist(&old, BUNDLE_ID, "0.2.0");
        keep_previous(&old, &prev, &tools).unwrap();
        assert!(prev.join("Contents/Info.plist").exists());

        let target = t.path().join("precious");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("keep"), "x").unwrap();
        fs::remove_dir_all(&prev).unwrap();
        std::os::unix::fs::symlink(&target, &prev).unwrap();
        let old = t.path().join("b/Margin.app");
        write_plist(&old, BUNDLE_ID, "0.2.1");
        keep_previous(&old, &prev, &tools).unwrap();
        assert!(fs::symlink_metadata(&prev).unwrap().is_dir());
        assert!(target.join("keep").exists(), "the symlink's target is untouched");
    }
}
