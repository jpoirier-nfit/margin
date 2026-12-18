//! Web panes: the address rule and the server probe.
//!
//! `check_url` is `checkWebUrl` in `src/lib/webUrl.ts` written in Rust; both run the cases in
//! `src/lib/webUrlCases.json`. The navigation guard in `lib.rs` lets a frame go only where `check_url` allows, so a
//! redirect or a link that leaves the allowlist is cancelled. `probe` opens a TCP connection to the address's port and
//! closes it, sending nothing, so the UI can tell a stopped server from a slow page.

use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

pub const MAX_URL_CHARS: usize = 2048;
const HOSTS: [&str; 2] = ["127.0.0.1", "localhost"];
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
/// The most probes that run at once; one more is refused, and the pane offers Retry.
pub const MAX_PROBES: usize = 4;
static PROBES: AtomicUsize = AtomicUsize::new(0);

/// A probe slot, given back when dropped.
struct Slot<'a>(&'a AtomicUsize);

impl<'a> Slot<'a> {
    fn take(count: &'a AtomicUsize) -> Option<Self> {
        count.try_update(Ordering::AcqRel, Ordering::Acquire, |n| (n < MAX_PROBES).then_some(n + 1)).ok().map(|_| Slot(count))
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

const HOST_RULE: &str = "Only 127.0.0.1 and localhost are allowed.";

/// The address, normalized, when a web pane may show it; otherwise why not.
pub fn check_url(raw: &str) -> Result<url::Url, String> {
    if raw.is_empty() {
        return Err("Enter an address.".into());
    }
    if raw.len() > MAX_URL_CHARS {
        return Err(format!("The address is longer than {MAX_URL_CHARS} characters."));
    }
    if raw.bytes().any(|b| b <= 0x20 || b >= 0x7f || b == b'\\') {
        return Err("The address has a space, a control character, a backslash or a non-ASCII character.".into());
    }
    let Some(rest) = raw.strip_prefix("http://").or_else(|| raw.strip_prefix("https://")) else {
        return Err("Only http:// and https:// addresses are allowed, written in lowercase.".into());
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let colon = authority.find(':');
    let host = colon.map_or(authority, |i| &authority[..i]);
    if !HOSTS.contains(&host) {
        return Err(HOST_RULE.into());
    }
    if let Some(i) = colon {
        let port = &authority[i + 1..];
        let digits = !port.is_empty() && port.len() <= 5 && port.bytes().all(|b| b.is_ascii_digit());
        if !digits || port.starts_with('0') || port.parse::<u32>().map_or(true, |p| p > 65535) {
            return Err("The port must be a number from 1 to 65535.".into());
        }
    }
    let url = url::Url::parse(raw).map_err(|_| "The address cannot be read.".to_string())?;
    let host_ok = match url.host() {
        Some(url::Host::Domain(d)) => d == "localhost",
        Some(url::Host::Ipv4(ip)) => ip == std::net::Ipv4Addr::LOCALHOST,
        Some(url::Host::Ipv6(_)) | None => false,
    };
    if !url.username().is_empty() || url.password().is_some() || !host_ok {
        return Err(HOST_RULE.into());
    }
    Ok(url)
}

/// The socket addresses behind an allowed URL: `localhost` is tried on both loopback addresses.
fn probe_addrs(url: &url::Url) -> Vec<SocketAddr> {
    let port = url.port_or_known_default().unwrap_or(80);
    let v4 = SocketAddr::from(([127, 0, 0, 1], port));
    let v6 = SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, port));
    match url.host() {
        Some(url::Host::Ipv4(_)) => vec![v4],
        _ => vec![v4, v6],
    }
}

/// True when something accepts a connection on any of `addrs`.
fn any_listening(addrs: &[SocketAddr], timeout: Duration) -> bool {
    addrs.iter().any(|a| TcpStream::connect_timeout(a, timeout).is_ok())
}

/// Whether a server answers at an allowed address. A refused address is an error, and nothing is dialled.
pub fn probe(raw: &str) -> Result<bool, String> {
    probe_with(raw, &PROBES)
}

fn probe_with(raw: &str, count: &AtomicUsize) -> Result<bool, String> {
    let url = check_url(raw)?;
    let _slot = Slot::take(count).ok_or_else(|| format!("More than {MAX_PROBES} servers are being checked at once."))?;
    Ok(any_listening(&probe_addrs(&url), PROBE_TIMEOUT))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[derive(serde::Deserialize)]
    struct Case {
        url: String,
        ok: bool,
        normalized: Option<String>,
    }

    #[test]
    fn check_url_agrees_with_the_frontend_on_every_shared_case() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../src/lib/webUrlCases.json")).unwrap();
        assert!(cases.len() > 60);
        for c in cases {
            let got = check_url(&c.url);
            assert_eq!(got.is_ok(), c.ok, "{:?}: {got:?}", c.url);
            if let (Ok(u), Some(n)) = (&got, &c.normalized) {
                assert_eq!(u.as_str(), n, "{:?}", c.url);
            }
        }
    }

    #[test]
    fn check_url_caps_the_length() {
        let base = "http://localhost/";
        let at = format!("{base}{}", "a".repeat(MAX_URL_CHARS - base.len()));
        assert!(check_url(&at).is_ok());
        assert!(check_url(&format!("{at}a")).is_err());
    }

    #[test]
    fn a_port_out_of_range_is_refused_by_the_port_rule() {
        for u in ["http://localhost:0/", "http://localhost:65536/", "http://localhost:08080/"] {
            assert_eq!(check_url(u).unwrap_err(), "The port must be a number from 1 to 65535.", "{u}");
        }
    }

    #[test]
    fn a_normalized_url_passes_again_so_the_guard_accepts_what_webkit_sends() {
        for u in ["http://localhost:8080/a%20b?x=1#y", "https://127.0.0.1/", "http://localhost:9000/p"] {
            let once = check_url(u).unwrap();
            assert_eq!(check_url(once.as_str()).unwrap(), once);
        }
    }

    #[test]
    fn localhost_is_probed_on_both_loopback_addresses_and_literals_on_their_own() {
        let addrs = |u: &str| probe_addrs(&check_url(u).unwrap());
        assert_eq!(addrs("http://127.0.0.1:8080/"), vec!["127.0.0.1:8080".parse::<SocketAddr>().unwrap()]);
        assert_eq!(addrs("http://localhost/").len(), 2);
        assert_eq!(addrs("https://localhost/")[0].port(), 443);
    }

    #[test]
    fn probe_sees_a_listening_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert_eq!(probe(&format!("http://127.0.0.1:{port}/")), Ok(true));
    }

    #[test]
    fn at_most_max_probes_run_at_once_and_a_finished_one_frees_its_slot() {
        let count = AtomicUsize::new(0);
        let held: Vec<_> = (0..MAX_PROBES).map(|_| Slot::take(&count).unwrap()).collect();
        assert!(Slot::take(&count).is_none());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/", listener.local_addr().unwrap().port());
        assert!(probe_with(&url, &count).unwrap_err().contains("at once"));
        drop(held);
        assert_eq!(probe_with(&url, &count), Ok(true));
        assert_eq!(count.load(Ordering::Acquire), 0);
    }

    #[test]
    fn nothing_listening_is_not_up() {
        // Port 0 cannot be connected to, so this needs no free port.
        assert!(!any_listening(&["127.0.0.1:0".parse().unwrap()], Duration::from_millis(200)));
    }

    #[test]
    fn the_app_frames_only_its_pdf_scheme_and_the_two_loopback_hosts_and_no_page_frames_the_app() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let csp = conf["app"]["security"]["csp"].as_str().unwrap();
        let frame_src = csp.split(';').map(str::trim).find_map(|d| d.strip_prefix("frame-src ")).unwrap();
        let mut got: Vec<String> = frame_src.split(' ').map(String::from).collect();
        let mut want = vec!["margin-pdf:".to_string()];
        for scheme in ["http", "https"] {
            want.extend(HOSTS.iter().map(|h| format!("{scheme}://{h}:*")));
        }
        got.sort();
        want.sort();
        assert_eq!(got, want);
        assert!(csp.contains("connect-src ipc: http://ipc.localhost;"), "a web pane needs no connect-src: {csp}");
        // No page, a web pane's included, can frame the app itself.
        assert!(csp.split(';').map(str::trim).any(|d| d == "frame-ancestors 'none'"), "{csp}");
        // The preview's images, video and audio come through the asset protocol.
        for d in ["img-src", "media-src"] {
            let sources = csp.split(';').map(str::trim).find_map(|x| x.strip_prefix(d).map(str::trim)).unwrap();
            assert!(sources.split(' ').any(|x| x == "asset:"), "{d} needs asset: {csp}");
        }
        // The asset protocol starts with nothing in scope; the preview adds one file at a time (`preview.rs`).
        assert_eq!(conf["app"]["security"]["assetProtocol"]["scope"], serde_json::json!([]));
    }

    /// A frame gets none of Tauri's scripts (they are injected into the main frame only), so it has no invoke key; and
    /// its URL is a remote origin, which Tauri refuses every command unless a capability lists that URL. This pins the
    /// second half: no capability names a remote URL or another window, and no global `__TAURI__` is injected.
    #[test]
    fn no_capability_reaches_a_web_page_and_there_is_no_global_tauri() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert!(cap.get("remote").is_none(), "{cap}");
        assert_eq!(cap["windows"], serde_json::json!(["main"]));
        assert!(cap.get("webviews").is_none(), "{cap}");
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let files: Vec<_> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(files, vec![std::ffi::OsString::from("default.json")], "a capability file was added: check it has no remote URLs");
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert!(conf["app"].get("withGlobalTauri").is_none_or(|v| v == false), "withGlobalTauri must stay off");
    }

    #[test]
    fn probe_refuses_an_address_outside_the_allowlist_without_dialling() {
        assert!(probe("http://example.com/").is_err());
        assert!(probe("http://127.0.0.1@example.com/").is_err());
    }
}
