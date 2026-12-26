//! The real network clients and system tools behind `release_update`'s `Net` and `Tools`. A request
//! is first an unauthenticated https GET to GitHub; when GitHub refuses it, the owner's `gh` (at a fixed
//! path) makes it signed in, so Margin never holds a token. Every tool runs from a fixed absolute path
//! with its arguments passed one by one, never through a shell built from data.

use crate::release_update::{self, Answer, Fallback, Kind, Net, NetError, Tools};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

/// GitHub as the updater reaches it: without a token first, then through the owner's signed-in `gh`.
pub fn github() -> Fallback<Http, GhCli> {
    Fallback { anon: Http::new(), signed_in: GhCli::new() }
}

/// Where Margin looks for `gh`: an app opened from Finder has no Homebrew PATH, so only these.
pub const GH_PATHS: &[&str] = &["/opt/homebrew/bin/gh", "/usr/local/bin/gh"];

/// The owner's `gh`, signed in. It makes the request itself, so Margin never sees, stores or passes a
/// token; it runs with the fixed arguments `release_update::gh_args` allows and no shell.
pub struct GhCli {
    paths: Vec<PathBuf>,
}

impl GhCli {
    pub fn new() -> GhCli {
        GhCli::at(GH_PATHS.iter().map(|p| PathBuf::from(*p)).collect())
    }

    /// Looks for `gh` at `paths`, in order.
    pub fn at(paths: Vec<PathBuf>) -> GhCli {
        GhCli { paths }
    }

    fn command(gh: &Path) -> Command {
        let mut cmd = Command::new(gh);
        cmd.env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1").env("NO_COLOR", "1");
        cmd
    }
}

impl Net for GhCli {
    fn get(&self, url: &str, kind: Kind, limit: u64, out: &mut dyn Write) -> Result<u64, NetError> {
        let args = release_update::gh_args(url, kind)?;
        let gh = self.paths.iter().find(|p| p.is_file()).ok_or_else(|| NetError::Other(release_update::GH_MISSING.into()))?;
        if run(GhCli::command(gh).args(["auth", "status", "--hostname", "github.com"]), "gh auth status", QUICK).is_err() {
            return Err(NetError::Other(release_update::GH_SIGNED_OUT.into()));
        }
        let time = match kind {
            Kind::Api => Duration::from_secs(60),
            Kind::Asset => Duration::from_secs(30 * 60),
        };
        stream(GhCli::command(gh).args(&args), limit, time, out)
    }
}

/// Runs `cmd`, copying at most `limit` bytes of its standard output to `out`, and stops it when it
/// writes more or runs longer than `time`. A failure is read from its standard error.
fn stream(cmd: &mut Command, limit: u64, time: Duration, out: &mut dyn Write) -> Result<u64, NetError> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| NetError::Other(format!("could not run gh: {e}")))?;
    let mut stdout = child.stdout.take().ok_or_else(|| NetError::Other("could not read gh's output".into()))?;
    let mut stderr = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(s) = stderr.as_mut() {
            let _ = s.take(64 * 1024).read_to_string(&mut text);
        }
        text
    });
    let child = Arc::new(Mutex::new(child));
    let (done, wait) = mpsc::channel::<()>();
    let watchdog = {
        let child = Arc::clone(&child);
        std::thread::spawn(move || {
            let late = matches!(wait.recv_timeout(time), Err(mpsc::RecvTimeoutError::Timeout));
            if late {
                kill(&child);
            }
            late
        })
    };
    let copied = release_update::copy_limited(&mut stdout, out, limit);
    drop(stdout);
    if copied.is_err() {
        kill(&child);
    }
    let status = loop {
        match child.lock().map(|mut c| c.try_wait()) {
            Ok(Ok(Some(status))) => break Some(status),
            Ok(Ok(None)) => std::thread::sleep(Duration::from_millis(50)),
            _ => break None,
        }
    };
    let _ = done.send(());
    let late = watchdog.join().unwrap_or(false);
    let err = reader.join().unwrap_or_default();
    if late {
        return Err(NetError::Other(format!("gh took longer than {} seconds and was stopped", time.as_secs())));
    }
    let n = copied.map_err(|e| NetError::Other(format!("the download stopped ({e})")))?;
    match status {
        Some(s) if s.success() => Ok(n),
        Some(_) => Err(release_update::gh_failure(&err)),
        None => Err(NetError::Other("could not wait for gh".into())),
    }
}

fn kill(child: &Mutex<std::process::Child>) {
    if let Ok(mut c) = child.lock() {
        let _ = c.kill();
    }
}

/// HTTPS through rustls with the system's trust store; no proxy, no cookies, no token, and redirects
/// followed only to the hosts `Kind` allows.
pub struct Http {
    api: ureq::Agent,
    asset: ureq::Agent,
}

impl Http {
    pub fn new() -> Http {
        let agent = |global: Duration| -> ureq::Agent {
            ureq::Agent::config_builder()
                .https_only(true)
                .proxy(None)
                .max_redirects(0)
                .http_status_as_error(false)
                .user_agent(concat!("Margin/", env!("CARGO_PKG_VERSION")))
                .timeout_global(Some(global))
                .timeout_connect(Some(Duration::from_secs(15)))
                .timeout_per_read(Some(Duration::from_secs(60)))
                .tls_config(ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
                .build()
                .into()
        };
        Http { api: agent(Duration::from_secs(20)), asset: agent(Duration::from_secs(30 * 60)) }
    }
}

impl Net for Http {
    fn get(&self, url: &str, kind: Kind, limit: u64, out: &mut dyn Write) -> Result<u64, NetError> {
        let (agent, accept) = match kind {
            Kind::Api => (&self.api, "application/vnd.github+json"),
            Kind::Asset => (&self.asset, "application/octet-stream"),
        };
        let resp = release_update::follow(url, kind, |url| {
            let mut req = agent.get(url.as_str()).header("Accept", accept);
            if kind == Kind::Api {
                req = req.header("X-GitHub-Api-Version", "2022-11-28");
            }
            let resp = req.call().map_err(|e| NetError::Other(plain(&e)))?;
            Ok(match resp.status().as_u16() {
                300..400 => Answer::Redirect(resp.headers().get("location").and_then(|v| v.to_str().ok()).map(str::to_string)),
                200 => Answer::Body(resp),
                status => Answer::Status(status),
            })
        })?;
        let mut body = resp.into_body().into_with_config().reader();
        release_update::copy_limited(&mut body, out, limit).map_err(|e| NetError::Other(format!("the download stopped ({e})")))
    }
}

fn plain(e: &ureq::Error) -> String {
    match e {
        ureq::Error::Timeout(_) => "the connection timed out".into(),
        ureq::Error::HostNotFound => "GitHub could not be reached (are you offline?)".into(),
        ureq::Error::Io(_) | ureq::Error::ConnectionFailed => "the connection to GitHub failed".into(),
        other => other.to_string(),
    }
}

/// `hdiutil`, `ditto`, `codesign` and `xattr`.
pub struct System;

const SLOW: Duration = Duration::from_secs(120);
const QUICK: Duration = Duration::from_secs(30);

/// Runs `cmd`, killing it when it takes longer than `limit`.
fn run(cmd: &mut Command, what: &str, limit: Duration) -> Result<(), String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run {what}: {e}."))?;
    let mut stderr = child.stderr.take();
    // Read on another thread so a chatty tool cannot block on a full pipe.
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(s) = stderr.as_mut() {
            let _ = s.take(64 * 1024).read_to_string(&mut text);
        }
        text
    });
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{what} took longer than {} seconds and was stopped.", limit.as_secs()));
            }
            Err(e) => return Err(format!("Could not run {what}: {e}.")),
        }
    };
    if status.success() {
        return Ok(());
    }
    let err = reader.join().unwrap_or_default();
    let err = err.trim();
    Err(format!("{what} failed{}{}", if err.is_empty() { "" } else { ": " }, err.chars().take(300).collect::<String>()))
}

impl Tools for System {
    fn attach(&self, dmg: &Path, mountpoint: &Path) -> Result<(), String> {
        run(
            Command::new("/usr/bin/hdiutil")
                .args(["attach", "-readonly", "-nobrowse", "-noverify", "-noautoopen", "-quiet", "-mountpoint"])
                .arg(mountpoint)
                .arg(dmg),
            "Opening the download",
            SLOW,
        )
    }

    fn detach(&self, mountpoint: &Path) -> Result<(), String> {
        run(Command::new("/usr/bin/hdiutil").args(["detach", "-quiet"]).arg(mountpoint), "Closing the download", QUICK).or_else(|_| {
            run(Command::new("/usr/bin/hdiutil").args(["detach", "-quiet", "-force"]).arg(mountpoint), "Closing the download", QUICK)
        })
    }

    fn copy_bundle(&self, from: &Path, to: &Path) -> Result<(), String> {
        run(Command::new("/usr/bin/ditto").arg(from).arg(to), "Copying the new version", SLOW)
    }

    fn verify_signature(&self, app: &Path) -> Result<(), String> {
        run(Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict"]).arg(app), "Checking the new version's signature", SLOW)
    }

    fn clear_quarantine(&self, app: &Path) -> Result<(), String> {
        run(Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(app), "Clearing the download mark", QUICK)
    }

    fn mounts_under(&self, dir: &Path) -> Vec<PathBuf> {
        let Ok(dir) = std::fs::canonicalize(dir) else { return vec![] };
        mount_points().into_iter().filter(|m| m.starts_with(&dir)).collect()
    }
}

/// Every mounted file system's mount point, from `getmntinfo`.
fn mount_points() -> Vec<PathBuf> {
    use std::{ffi::CStr, os::unix::ffi::OsStrExt};
    let mut buf: *mut libc::statfs = std::ptr::null_mut();
    // SAFETY: getmntinfo points `buf` at `n` statfs records it owns, valid until the next call on this thread.
    let n = unsafe { libc::getmntinfo(&mut buf, libc::MNT_NOWAIT) };
    if n <= 0 || buf.is_null() {
        return vec![];
    }
    // SAFETY: see above; `n` records start at `buf`, and each f_mntonname is NUL-terminated.
    unsafe { std::slice::from_raw_parts(buf, n as usize) }
        .iter()
        .map(|fs| {
            let name = unsafe { CStr::from_ptr(fs.f_mntonname.as_ptr()) };
            PathBuf::from(std::ffi::OsStr::from_bytes(name.to_bytes()))
        })
        .collect()
}

/// Opens `app` as a new instance once this process has exited (waiting at most 30 seconds), so the new
/// copy can take the bridge's port. The script is fixed; the process id and path are its arguments.
pub fn relaunch_when_gone(app: &Path) -> Result<(), String> {
    const SCRIPT: &str = r#"i=0; while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.2; i=$((i+1)); done; exec /usr/bin/open -n "$2""#;
    Command::new("/bin/sh")
        .args(["-c", SCRIPT, "margin-relaunch"])
        .arg(std::process::id().to_string())
        .arg(app)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not restart Margin: {e}. Open it again from Applications."))
}

#[cfg(test)]
mod tests {
    //! These run the real tools and the network, so they are ignored by default:
    //! `cargo test --manifest-path src-tauri/Cargo.toml release_sys -- --ignored`.
    use super::*;
    use crate::release_update::{self as ru, BUNDLE_ID, Paths, Release, Version};
    use sha2::Digest;
    use url::Url;
    use std::{collections::HashMap, fs};

    /// Serves files from disk by URL, after the same URL check the real client makes.
    struct FileNet(HashMap<String, std::path::PathBuf>);

    impl Net for FileNet {
        fn get(&self, url: &str, kind: Kind, limit: u64, out: &mut dyn Write) -> Result<u64, NetError> {
            ru::check_url(&Url::parse(url).unwrap(), kind.hosts()).map_err(NetError::Other)?;
            let path = self.0.get(url).ok_or(NetError::Status(404))?;
            ru::copy_limited(&mut fs::File::open(path).unwrap(), out, limit).map_err(|e| NetError::Other(e.to_string()))
        }
    }

    fn sh(cmd: &mut Command) {
        let out = cmd.output().unwrap();
        assert!(out.status.success(), "{cmd:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// An ad hoc signed bundle with a real Mach-O executable.
    fn fake_app(app: &Path, version: &str) {
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        let mut d = plist::Dictionary::new();
        d.insert("CFBundleIdentifier".into(), BUNDLE_ID.into());
        d.insert("CFBundleShortVersionString".into(), version.into());
        d.insert("CFBundleVersion".into(), version.into());
        d.insert("CFBundleExecutable".into(), "margin".into());
        d.insert("CFBundlePackageType".into(), "APPL".into());
        plist::Value::Dictionary(d).to_file_xml(app.join("Contents/Info.plist")).unwrap();
        fs::copy("/usr/bin/true", app.join("Contents/MacOS/margin")).unwrap();
        sh(Command::new("/usr/bin/codesign").args(["--force", "--deep", "--sign", "-"]).arg(app));
    }

    /// A release v0.3.0 whose .dmg holds `app_tweak`'s version of Margin.app, and a running 0.2.0 in a
    /// temporary Applications folder.
    fn setup(t: &Path, tamper: bool) -> (FileNet, Release, Paths) {
        let src = t.join("src");
        fake_app(&src.join("Margin.app"), "0.3.0");
        if tamper {
            fs::write(src.join("Margin.app/Contents/extra"), "added after signing").unwrap();
        }
        std::os::unix::fs::symlink("/Applications", src.join("Applications")).unwrap();
        let dmg = t.join("Margin_0.3.0_universal.dmg");
        sh(Command::new("/usr/bin/hdiutil").args(["create", "-quiet", "-volname", "Margin", "-format", "UDZO", "-srcfolder"]).arg(&src).arg(&dmg));
        let out = Command::new("/usr/bin/shasum").args(["-a", "256"]).arg(&dmg).current_dir(t).output().unwrap();
        let hash = String::from_utf8(out.stdout).unwrap().split_whitespace().next().unwrap().to_string();
        let sum = t.join("sum");
        fs::write(&sum, format!("{hash}  Margin_0.3.0_universal.dmg\n")).unwrap();
        let tag = "v0.3.0";
        let mk = |name: &str, path: &Path| ru::Asset { name: name.into(), url: ru::download_url(tag, name), size: fs::metadata(path).unwrap().len() };
        let release = Release {
            version: Version::parse("0.3.0").unwrap(),
            tag: tag.into(),
            dmg: mk("Margin_0.3.0_universal.dmg", &dmg),
            sum: mk("Margin_0.3.0_universal.dmg.sha256", &sum),
        };
        let net = FileNet(HashMap::from([(release.dmg.url.clone(), dmg), (release.sum.url.clone(), sum)]));
        let dest = t.join("Applications/Margin.app");
        fake_app(&dest, "0.2.0");
        let paths = Paths { dest, previous: t.join("state/previous/Margin.app"), work_root: t.join("cache/release-update") };
        (net, release, paths)
    }

    fn version_of(app: &Path) -> String {
        let p = plist::Value::from_file(app.join("Contents/Info.plist")).unwrap();
        p.as_dictionary().unwrap().get("CFBundleShortVersionString").unwrap().as_string().unwrap().to_string()
    }

    fn mounted_under(dir: &Path) -> bool {
        let out = Command::new("/sbin/mount").output().unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&*fs::canonicalize(dir).unwrap().to_string_lossy())
    }

    #[test]
    #[ignore = "runs hdiutil, ditto and codesign"]
    fn installs_a_real_dmg_with_the_real_tools() {
        let t = tempfile::tempdir().unwrap();
        let (net, release, paths) = setup(t.path(), false);
        ru::install(&net, &System, &release, &paths, &|_| {}).unwrap();
        assert_eq!(version_of(&paths.dest), "0.3.0");
        assert_eq!(version_of(&paths.previous), "0.2.0");
        run(Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict"]).arg(&paths.dest), "codesign", SLOW).unwrap();
        assert!(!mounted_under(t.path()), "the image is still mounted");
        let work: Vec<_> = fs::read_dir(&paths.work_root).unwrap().filter_map(Result::ok).map(|e| e.file_name()).collect();
        assert_eq!(work, [".lock"], "only the lock file is left");
        let left: Vec<_> = fs::read_dir(t.path().join("Applications")).unwrap().filter_map(Result::ok).map(|e| e.file_name()).collect();
        assert_eq!(left, ["Margin.app"]);
    }

    #[test]
    #[ignore = "runs hdiutil, ditto and codesign"]
    fn a_tampered_app_is_refused_by_codesign_and_the_image_is_detached() {
        let t = tempfile::tempdir().unwrap();
        let (net, release, paths) = setup(t.path(), true);
        let err = ru::install(&net, &System, &release, &paths, &|_| {}).unwrap_err();
        assert!(err.contains("signature"), "{err}");
        assert_eq!(version_of(&paths.dest), "0.2.0");
        assert!(!paths.previous.exists());
        assert!(!mounted_under(t.path()), "the image is still mounted");
        let left: Vec<_> = fs::read_dir(t.path().join("Applications")).unwrap().filter_map(Result::ok).map(|e| e.file_name()).collect();
        assert_eq!(left, ["Margin.app"]);
    }

    /// The real asset from GitHub, and a checksum file made here from it.
    struct PublishedDmg {
        http: Http,
        sum_url: String,
        sum: Vec<u8>,
    }

    impl Net for PublishedDmg {
        fn get(&self, url: &str, kind: Kind, limit: u64, out: &mut dyn Write) -> Result<u64, NetError> {
            if url == self.sum_url {
                return ru::copy_limited(&mut self.sum.as_slice(), out, limit).map_err(|e| NetError::Other(e.to_string()));
            }
            self.http.get(url, kind, limit, out)
        }
    }

    #[test]
    #[ignore = "downloads v0.1.0 from GitHub and runs hdiutil, ditto and codesign on it"]
    fn installs_the_published_v0_1_0_dmg_into_a_temporary_folder() {
        let t = tempfile::tempdir().unwrap();
        let name = "Margin_0.1.0_universal.dmg";
        let url = ru::download_url("v0.1.0", name);
        let mut bytes = Vec::new();
        Http::new().get(&url, Kind::Asset, ru::MAX_DMG_BYTES, &mut bytes).unwrap();
        let hash: String = sha2::Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
        let sum_url = ru::download_url("v0.1.0", &format!("{name}.sha256"));
        let net = PublishedDmg { http: Http::new(), sum_url: sum_url.clone(), sum: format!("{hash}  {name}\n").into_bytes() };
        let release = Release {
            version: Version::parse("0.1.0").unwrap(),
            tag: "v0.1.0".into(),
            dmg: ru::Asset { name: name.into(), url, size: bytes.len() as u64 },
            sum: ru::Asset { name: format!("{name}.sha256"), url: sum_url, size: 100 },
        };
        let dest = t.path().join("Applications/Margin.app");
        fake_app(&dest, "0.0.9");
        let paths = Paths { dest: dest.clone(), previous: t.path().join("state/previous/Margin.app"), work_root: t.path().join("cache/release-update") };
        ru::install(&net, &System, &release, &paths, &|_| {}).unwrap();
        assert_eq!(version_of(&dest), "0.1.0");
        assert_eq!(version_of(&paths.previous), "0.0.9");
        assert!(!mounted_under(t.path()));
    }

    #[test]
    fn a_tool_that_hangs_is_stopped_at_its_limit() {
        let start = Instant::now();
        let err = run(Command::new("/bin/sleep").arg("30"), "Sleeping", Duration::from_millis(300)).unwrap_err();
        assert!(err.contains("took longer than"), "{err}");
        assert!(start.elapsed() < Duration::from_secs(10));
        let err = run(Command::new("/bin/sh").args(["-c", "echo nope >&2; exit 3"]), "Failing", QUICK).unwrap_err();
        assert_eq!(err, "Failing failed: nope");
        assert!(run(&mut Command::new("/usr/bin/true"), "True", QUICK).is_ok());
    }

    /// A stand-in `gh` in `dir`: a script that records its arguments in `dir/args`, answers `auth status`
    /// with `auth_exit` and prints `dir/body` for anything else.
    fn fake_gh(dir: &Path, auth_exit: u8) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let gh = dir.join("gh");
        let script = format!(
            "#!/bin/sh\necho \"$*\" >> '{d}/args'\nif [ \"$1\" = auth ]; then\n  [ {auth_exit} = 0 ] || echo 'You are not logged into any GitHub hosts. To log in, run: gh auth login' >&2\n  exit {auth_exit}\nfi\ncat '{d}/body'\n",
            d = dir.display()
        );
        fs::write(&gh, script).unwrap();
        fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
        gh
    }

    #[test]
    fn gh_fetches_signed_in_with_fixed_arguments() {
        let t = tempfile::tempdir().unwrap();
        let gh = fake_gh(t.path(), 0);
        fs::write(t.path().join("body"), "{\"answer\":1}").unwrap();
        let cli = GhCli::at(vec![t.path().join("missing/gh"), gh]);
        let mut out = Vec::new();
        assert_eq!(cli.get(ru::API_URL, Kind::Api, 1024, &mut out).unwrap(), 12);
        assert_eq!(out, b"{\"answer\":1}");
        let url = ru::download_url("v0.3.0", "Margin_0.3.0_universal.dmg");
        let mut out = Vec::new();
        cli.get(&url, Kind::Asset, 1024, &mut out).unwrap();
        assert_eq!(out, b"{\"answer\":1}");
        assert_eq!(
            fs::read_to_string(t.path().join("args")).unwrap(),
            "auth status --hostname github.com\napi repos/jpoirier-nfit/margin/releases/latest\n\
             auth status --hostname github.com\nrelease download v0.3.0 --repo jpoirier-nfit/margin --pattern Margin_0.3.0_universal.dmg --output -\n"
        );
        assert!(cli.get(ru::API_URL, Kind::Api, 5, &mut Vec::new()).is_err(), "the limit holds");
        assert!(cli.get("https://evil.example/x", Kind::Asset, 1024, &mut Vec::new()).is_err());
    }

    #[test]
    fn a_missing_or_signed_out_gh_is_explained() {
        let t = tempfile::tempdir().unwrap();
        let none = GhCli::at(vec![t.path().join("nope/gh")]);
        assert_eq!(none.get(ru::API_URL, Kind::Api, 1024, &mut Vec::new()).unwrap_err(), NetError::Other(ru::GH_MISSING.into()));
        let gh = fake_gh(t.path(), 1);
        fs::write(t.path().join("body"), "should not be read").unwrap();
        let mut out = Vec::new();
        let err = GhCli::at(vec![gh]).get(ru::API_URL, Kind::Api, 1024, &mut out).unwrap_err();
        assert_eq!(err, NetError::Other(ru::GH_SIGNED_OUT.into()));
        assert!(out.is_empty());
        assert_eq!(fs::read_to_string(t.path().join("args")).unwrap(), "auth status --hostname github.com\n", "nothing is fetched signed out");
    }

    #[test]
    fn mount_points_include_the_root() {
        assert!(mount_points().iter().any(|m| m == Path::new("/")));
        assert!(System.mounts_under(Path::new("/nonexistent-margin-dir")).is_empty());
    }

    #[test]
    #[ignore = "runs hdiutil"]
    fn a_mount_left_under_the_work_root_is_found_and_detached() {
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("src");
        fs::create_dir(&src).unwrap();
        fs::write(src.join("x"), "x").unwrap();
        let dmg = t.path().join("x.dmg");
        sh(Command::new("/usr/bin/hdiutil").args(["create", "-quiet", "-volname", "X", "-format", "UDZO", "-srcfolder"]).arg(&src).arg(&dmg));
        let mnt = t.path().join("work/1-2/volume");
        fs::create_dir_all(&mnt).unwrap();
        System.attach(&dmg, &mnt).unwrap();
        let found = System.mounts_under(&t.path().join("work"));
        assert_eq!(found, [fs::canonicalize(&mnt).unwrap()]);
        System.detach(&found[0]).unwrap();
        assert!(System.mounts_under(&t.path().join("work")).is_empty());
    }

    #[test]
    #[ignore = "reads the public GitHub API"]
    fn checks_the_real_latest_release() {
        let c = ru::check(&ru::Session::new(), &Http::new(), Version::parse("0.0.1").unwrap());
        println!("{c:?}");
        assert!(c.is_ok() || c.as_ref().unwrap_err().contains("has no"), "{c:?}");
    }

    #[test]
    #[ignore = "downloads a published release asset from GitHub"]
    fn follows_the_release_download_redirect() {
        let url = ru::download_url("v0.1.0", "Margin_0.1.0_universal.dmg");
        let mut out = Vec::new();
        let n = Http::new().get(&url, Kind::Asset, ru::MAX_DMG_BYTES, &mut out).unwrap();
        assert_eq!(n as usize, out.len());
        assert!(n > 1_000_000);
        let mut small = Vec::new();
        assert!(Http::new().get(&url, Kind::Asset, 1000, &mut small).is_err(), "the limit holds");
        assert!(Http::new().get(&url, Kind::Api, ru::MAX_DMG_BYTES, &mut Vec::new()).is_err(), "github.com is not an API host");
    }
}
