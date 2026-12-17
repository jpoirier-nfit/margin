//! Signing in to a remote that needs a login, for a fetch that failed with `AuthRequired`.
//!
//! Four routes, tried in this order: `GH_TOKEN`/`GITHUB_TOKEN`, the GitHub CLI, a 1Password item read
//! with `op`, and (SSH remotes only) the 1Password SSH agent. A credential is only supplied for a host on
//! the approved list, and only to the one git process that retries the fetch: a token travels in that
//! child's environment, read by an inline credential helper scoped to the host, and never reaches disk,
//! argv, a log or an error.

use crate::fetch_error::{FetchErrorKind, FetchFailure};
use crate::git_ops::{self, Git};
use serde::Deserialize;
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const ROUTE_TIMEOUT: Duration = Duration::from_secs(30);
const TOKEN_MAX_LEN: usize = 512;
const OP_REF_MAX_LEN: usize = 200;
const MAX_HOSTS: usize = 20;
const TOKEN_ENV: &str = "MARGIN_GIT_TOKEN";

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AuthConfig {
    pub env: bool,
    pub gh: bool,
    pub op: bool,
    pub ssh_agent: bool,
    pub op_ref: String,
    pub hosts: Vec<String>,
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Route {
    Env,
    Gh,
    Op,
    SshAgent,
}

impl Route {
    fn label(self) -> &'static str {
        match self {
            Route::Env => "environment token",
            Route::Gh => "GitHub CLI",
            Route::Op => "1Password item",
            Route::SshAgent => "1Password SSH agent",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scheme {
    Https,
    Ssh,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteTarget {
    pub scheme: Scheme,
    pub host: String,
}

/// A plain lowercase hostname: no scheme, path, port or user name.
pub fn valid_host(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && h.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
}

/// `op://vault/item[/section]/field`, at most 200 characters, no whitespace.
pub fn valid_op_ref(r: &str) -> bool {
    let Some(rest) = r.strip_prefix("op://") else { return false };
    let parts: Vec<&str> = rest.split('/').collect();
    r.len() <= OP_REF_MAX_LEN
        && (2..=4).contains(&parts.len())
        && parts.iter().all(|p| !p.is_empty() && !p.chars().any(char::is_whitespace))
}

/// What comes before the path, unless it holds a `?` or `#`: those end the host for curl but not for
/// git's credential matching, so `https://evil.example#@github.com/` would be judged as github.com and
/// connect to evil.example.
fn authority_of(rest: &str) -> Option<&str> {
    rest.split('/').next().filter(|a| !a.contains(['?', '#']))
}

/// The host of a remote URL, strictly. `http://`, `git://`, file paths, ports on https and anything
/// whose host is not a plain hostname give `None`.
pub fn parse_remote(url: &str) -> Option<RemoteTarget> {
    let url = url.trim();
    let host_of = |authority: &str| -> Option<String> {
        if authority.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '\\' | '%')) {
            return None;
        }
        let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h).to_ascii_lowercase();
        valid_host(&host).then_some(host)
    };
    if let Some(rest) = url.strip_prefix("https://") {
        let authority = authority_of(rest)?;
        return host_of(authority).map(|host| RemoteTarget { scheme: Scheme::Https, host });
    }
    if let Some(rest) = url.strip_prefix("ssh://") {
        let authority = authority_of(rest)?;
        let authority = match authority.rsplit_once(':') {
            Some((a, port)) if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => a,
            _ => authority,
        };
        return host_of(authority).map(|host| RemoteTarget { scheme: Scheme::Ssh, host });
    }
    if url.contains("://") || url.starts_with('/') || url.starts_with('.') {
        return None;
    }
    let (authority, path) = url.split_once(':')?;
    if authority.contains(['/', '?', '#']) || path.is_empty() {
        return None;
    }
    host_of(authority).map(|host| RemoteTarget { scheme: Scheme::Ssh, host })
}

/// The approved hosts, validated, lowercased, de-duplicated and capped.
pub fn clean_hosts(hosts: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for h in hosts {
        let h = h.trim().to_ascii_lowercase();
        if valid_host(&h) && !out.contains(&h) && out.len() < MAX_HOSTS {
            out.push(h);
        }
    }
    out
}

pub fn approved(cfg: &AuthConfig, host: &str) -> bool {
    clean_hosts(&cfg.hosts).iter().any(|h| h == host)
}

/// A token that is wiped when dropped (best effort) and never printed.
pub struct Secret(Vec<u8>);

impl Secret {
    fn as_str(&self) -> &str {
        std::str::from_utf8(&self.0).unwrap_or("")
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.0.iter_mut().for_each(|b| *b = 0);
        std::hint::black_box(&mut self.0);
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(..)")
    }
}

/// A trimmed single-line token of printable characters, or `None`.
fn clean_token(out: &str) -> Option<Secret> {
    let t = out.trim();
    let ok = !t.is_empty() && t.len() <= TOKEN_MAX_LEN && t.chars().all(|c| c.is_ascii_graphic());
    ok.then(|| Secret(t.as_bytes().to_vec()))
}

/// What the routes need from the machine; tests supply a fake.
pub trait Host {
    fn var(&self, name: &str) -> Option<String>;
    fn socket_exists(&self, path: &Path) -> bool;
    fn home(&self) -> Option<PathBuf>;
    /// Runs `program` (found on the tool path) with a fixed argv, no shell, outside any repository.
    fn run(&self, program: &str, args: &[&str]) -> Result<String, String>;
}

pub struct SystemHost;

impl Host for SystemHost {
    fn var(&self, name: &str) -> Option<String> {
        std::env::var(name).ok()
    }

    fn socket_exists(&self, path: &Path) -> bool {
        use std::os::unix::fs::FileTypeExt;
        std::fs::metadata(path).map(|m| m.file_type().is_socket()).unwrap_or(false)
    }

    fn home(&self) -> Option<PathBuf> {
        std::env::var_os("HOME").map(PathBuf::from)
    }

    fn run(&self, program: &str, args: &[&str]) -> Result<String, String> {
        let tool_path = git_ops::tool_path();
        let exe = tool_path
            .split(':')
            .map(|d| Path::new(d).join(program))
            .find(|p| p.is_file())
            .ok_or_else(|| format!("{program} was not found"))?;
        let mut child = Command::new(exe)
            .args(args)
            .current_dir("/")
            .env("PATH", &tool_path)
            .env("GH_PROMPT_DISABLED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("{program} could not start: {e}"))?;
        let mut stdout = child.stdout.take().ok_or("no stdout")?;
        let reader = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stdout.read_to_string(&mut s);
            s
        });
        let started = Instant::now();
        let status = loop {
            if let Some(s) = child.try_wait().map_err(|e| format!("{program}: {e}"))? {
                break s;
            }
            if started.elapsed() > ROUTE_TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program} did not answer within {}s", ROUTE_TIMEOUT.as_secs()));
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let out = reader.join().unwrap_or_default();
        if status.success() {
            Ok(out)
        } else {
            Err(format!("{program} exited with {status}"))
        }
    }
}

fn agent_sockets(host: &dyn Host) -> Vec<PathBuf> {
    host.home()
        .map(|h| {
            vec![
                h.join("Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"),
                h.join(".1password/agent.sock"),
            ]
        })
        .unwrap_or_default()
}

fn find_agent_socket(host: &dyn Host) -> Option<PathBuf> {
    agent_sockets(host).into_iter().find(|p| host.socket_exists(p))
}

#[derive(Debug)]
pub enum Credential {
    Token(Secret),
    SshSock(PathBuf),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attempt {
    pub route: Route,
    pub ok: bool,
    pub detail: String,
}

#[derive(Debug)]
pub struct Outcome {
    pub credential: Option<(Route, Credential)>,
    pub attempts: Vec<Attempt>,
}

fn env_token(host: &dyn Host) -> Result<Secret, String> {
    let set: Vec<&str> = ["GH_TOKEN", "GITHUB_TOKEN"].into_iter().filter(|n| host.var(n).is_some_and(|v| !v.trim().is_empty())).collect();
    let Some(name) = set.first() else { return Err("GH_TOKEN and GITHUB_TOKEN are not set".into()) };
    clean_token(&host.var(name).unwrap_or_default()).ok_or_else(|| format!("{name} is not a usable token"))
}

fn gh_token(host: &dyn Host, target: &RemoteTarget) -> Result<Secret, String> {
    let out = host.run("gh", &["auth", "token", "--hostname", &target.host])?;
    clean_token(&out).ok_or_else(|| "gh returned no token".to_string())
}

fn op_token(host: &dyn Host, cfg: &AuthConfig) -> Result<Secret, String> {
    if !valid_op_ref(cfg.op_ref.trim()) {
        return Err("no valid op:// reference is set".into());
    }
    let out = host.run("op", &["read", cfg.op_ref.trim()])?;
    clean_token(&out).ok_or_else(|| "op returned no usable token".to_string())
}

fn agent_credential(host: &dyn Host) -> Result<PathBuf, String> {
    find_agent_socket(host).ok_or_else(|| "no 1Password SSH agent socket was found".to_string())
}

/// Tries the enabled routes that fit the remote, in order, until one yields a credential. A host that is
/// not approved gets nothing and no command is run.
pub fn acquire(cfg: &AuthConfig, target: &RemoteTarget, host: &dyn Host) -> Outcome {
    let mut attempts = Vec::new();
    if !approved(cfg, &target.host) {
        return Outcome { credential: None, attempts };
    }
    let mut note = |route: Route, r: &Result<(), String>| {
        attempts.push(Attempt { route, ok: r.is_ok(), detail: r.as_ref().err().cloned().unwrap_or_else(|| "ok".into()) });
    };
    let mut found = None;
    match target.scheme {
        Scheme::Https => {
            let routes: [(Route, bool); 3] = [(Route::Env, cfg.env), (Route::Gh, cfg.gh), (Route::Op, cfg.op)];
            for (route, on) in routes {
                if !on {
                    continue;
                }
                let got = match route {
                    Route::Env => env_token(host),
                    Route::Gh => gh_token(host, target),
                    _ => op_token(host, cfg),
                };
                note(route, &got.as_ref().map(|_| ()).map_err(Clone::clone));
                if let Ok(token) = got {
                    found = Some((route, Credential::Token(token)));
                    break;
                }
            }
        }
        Scheme::Ssh => {
            if cfg.ssh_agent {
                let got = agent_credential(host);
                note(Route::SshAgent, &got.as_ref().map(|_| ()).map_err(Clone::clone));
                found = got.ok().map(|p| (Route::SshAgent, Credential::SshSock(p)));
            }
        }
    }
    Outcome { credential: found, attempts }
}

/// Runs one route against a host without fetching. Never returns the token.
pub fn test_route(route: Route, cfg: &AuthConfig, target: &RemoteTarget, host: &dyn Host) -> (bool, String) {
    if !approved(cfg, &target.host) {
        return (false, format!("{} is not on the approved hosts list.", target.host));
    }
    let r = match route {
        Route::Env => env_token(host).map(|_| "token present"),
        Route::Gh => gh_token(host, target).map(|_| "gh returned a token"),
        Route::Op => op_token(host, cfg).map(|_| "read the item"),
        Route::SshAgent => agent_credential(host).map(|_| "agent socket found"),
    };
    match r {
        Ok(msg) => (true, msg.to_string()),
        Err(e) => (false, e),
    }
}

/// Lines for the Details section: which routes ran and why each failed. Holds no secret.
pub fn describe(attempts: &[Attempt]) -> String {
    if attempts.is_empty() {
        return "No sign-in route is enabled for this remote.".to_string();
    }
    let lines: Vec<String> = attempts
        .iter()
        .map(|a| format!("- {}: {}", a.route.label(), if a.ok { "used" } else { a.detail.as_str() }))
        .collect();
    format!("Sign-in routes tried:\n{}", lines.join("\n"))
}

/// What the retried fetch is given.
#[derive(Debug, Default)]
pub struct FetchExtras {
    /// `-c key=value` pairs. Holds no secret.
    pub config: Vec<String>,
    pub env: Vec<(String, String)>,
}

pub fn extras_for(credential: &Credential, target: &RemoteTarget) -> FetchExtras {
    match credential {
        Credential::Token(t) => FetchExtras {
            config: vec![
                "credential.helper=".into(),
                format!(
                    "credential.https://{}.helper=!f() {{ printf 'username=x-access-token\\npassword=%s\\n' \"${TOKEN_ENV}\"; }}; f",
                    target.host
                ),
                "http.followRedirects=false".into(),
            ],
            env: vec![(TOKEN_ENV.into(), t.as_str().to_string())],
        },
        Credential::SshSock(p) => FetchExtras {
            config: vec![],
            env: vec![("SSH_AUTH_SOCK".into(), p.to_string_lossy().into_owned())],
        },
    }
}

fn with_note(mut f: FetchFailure, note: &str) -> FetchFailure {
    f.raw = format!("{}\n\n{}", f.raw, note).trim().to_string();
    f
}

/// The remote a sign-in is for, or why Margin will not sign in to this repository. Every remote must
/// resolve (after `url.*.insteadOf`) to an approved host, because `fetch --all` hands the credential
/// route to each of them, and the repository's own config must not steer the network (proxy, TLS).
pub(crate) fn sign_in_target(git: &Git, cfg: &AuthConfig) -> Result<RemoteTarget, String> {
    if !git.guard.network.is_empty() {
        return Err(format!(
            "This repository's own network settings (proxy or TLS: {}) prevent signing in from Margin; fetch in a terminal.",
            git.guard.network.join(", ")
        ));
    }
    let (_, url) = git_ops::remote_in_use(git).ok_or("This repository has no remote.")?;
    let target = parse_remote(&url).ok_or("Margin does not sign in to this kind of remote URL.")?;
    if !approved(cfg, &target.host) {
        return Err(format!("{} is not on the approved hosts list.", target.host));
    }
    for (name, url) in git_ops::remote_urls(git) {
        match parse_remote(&url) {
            Some(t) if approved(cfg, &t.host) => {}
            _ => {
                return Err(format!(
                    "The remote \"{name}\" is not on an approved host, and a fetch reaches every remote, so Margin will not sign in here."
                ));
            }
        }
    }
    Ok(target)
}

/// Fetches; when that fails for want of a login and a route can supply one for an approved host, fetches
/// once more with it.
pub fn fetch_signing_in(root: &str, cfg: &AuthConfig, host: &dyn Host) -> Result<(), FetchFailure> {
    let first = match git_ops::fetch(root) {
        Ok(()) => return Ok(()),
        Err(f) => f,
    };
    if first.kind != FetchErrorKind::AuthRequired {
        return Err(first);
    }
    let target = match sign_in_target(&Git::new(root), cfg) {
        Ok(t) => t,
        Err(note) => return Err(with_note(first, &note)),
    };
    let outcome = acquire(cfg, &target, host);
    let Some((route, credential)) = outcome.credential else {
        return Err(with_note(first, &describe(&outcome.attempts)));
    };
    let extras = extras_for(&credential, &target);
    drop(credential);
    git_ops::fetch_with(root, &extras)
        .map_err(|f| with_note(f, &format!("Signed in with the {}, but the remote still refused.", route.label())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, collections::HashMap};

    #[derive(Default)]
    struct Fake {
        vars: HashMap<String, String>,
        commands: HashMap<String, Result<String, String>>,
        sockets: Vec<PathBuf>,
        ran: RefCell<Vec<String>>,
    }

    impl Host for Fake {
        fn var(&self, name: &str) -> Option<String> {
            self.vars.get(name).cloned()
        }
        fn socket_exists(&self, path: &Path) -> bool {
            self.sockets.iter().any(|s| s == path)
        }
        fn home(&self) -> Option<PathBuf> {
            Some(PathBuf::from("/home/demo"))
        }
        fn run(&self, program: &str, args: &[&str]) -> Result<String, String> {
            self.ran.borrow_mut().push(format!("{program} {}", args.join(" ")));
            self.commands.get(program).cloned().unwrap_or_else(|| Err(format!("{program} was not found")))
        }
    }

    fn cfg() -> AuthConfig {
        AuthConfig {
            env: true,
            gh: true,
            op: true,
            ssh_agent: true,
            op_ref: "op://Private/GitHub/token".into(),
            hosts: vec!["github.com".into()],
        }
    }

    fn https(host: &str) -> RemoteTarget {
        RemoteTarget { scheme: Scheme::Https, host: host.into() }
    }

    fn token_of(o: &Outcome) -> Option<String> {
        match &o.credential {
            Some((_, Credential::Token(t))) => Some(t.as_str().to_string()),
            _ => None,
        }
    }

    #[test]
    fn parse_remote_reads_the_host_strictly() {
        let https_cases = [
            ("https://github.com/o/r.git", "github.com"),
            ("https://demo@github.com/o/r", "github.com"),
            ("https://demo:pw@GitHub.com/o/r", "github.com"),
        ];
        for (url, host) in https_cases {
            assert_eq!(parse_remote(url), Some(https(host)), "{url}");
        }
        let ssh_cases = [
            ("git@github.com:o/r.git", "github.com"),
            ("ssh://git@github.com/o/r.git", "github.com"),
            ("ssh://git@github.com:22/o/r.git", "github.com"),
        ];
        for (url, host) in ssh_cases {
            assert_eq!(parse_remote(url), Some(RemoteTarget { scheme: Scheme::Ssh, host: host.into() }), "{url}");
        }
        for url in [
            "http://github.com/o/r",
            "git://github.com/o/r",
            "/srv/repo.git",
            "./repo",
            "file:///x",
            "https://github.com:8443/o/r",
            "https://github.com.evil.com@x y/o",
            "https://exa mple.com/r",
            "https://evil.com\\@github.com/r",
            "https:///r",
            "https://evil.example#@github.com/x",
            "https://evil.example?@github.com/x",
            "ssh://evil.example#@github.com/x",
            "evil.example#@github.com:x",
            "",
        ] {
            let got = parse_remote(url);
            assert!(got.as_ref().is_none_or(|t| t.host != "github.com"), "{url} -> {got:?}");
        }
        assert_eq!(parse_remote("https://github.com:8443/o/r"), None);
        assert_eq!(parse_remote("https://evil.com@github.com.evil.com/r").unwrap().host, "github.com.evil.com");
        for url in ["https://evil.example#@github.com/x", "https://evil.example?@github.com/x", "https://github.com?x/r"] {
            assert_eq!(parse_remote(url), None, "{url}");
        }
    }

    /// A real repository with `origin` on an approved host plus whatever `setup` adds to its own config.
    fn sign_in_repo(setup: &[&[&str]]) -> (tempfile::TempDir, Result<RemoteTarget, String>) {
        let d = tempfile::tempdir().unwrap();
        let g = |args: &[&str]| {
            let ok = Command::new("git").arg("-C").arg(d.path()).args(args).env("GIT_CONFIG_GLOBAL", "/dev/null").status().unwrap();
            assert!(ok.success(), "git {args:?}");
        };
        g(&["init", "-q"]);
        g(&["remote", "add", "origin", "https://git.example.com/acme/widgets.git"]);
        for args in setup {
            g(args);
        }
        let cfg = AuthConfig { hosts: vec!["git.example.com".into()], ..cfg() };
        let got = sign_in_target(&Git::new(d.path().to_str().unwrap()), &cfg);
        (d, got)
    }

    #[test]
    fn signing_in_is_refused_when_the_repository_steers_the_network() {
        let (_d, ok) = sign_in_repo(&[]);
        assert_eq!(ok.unwrap().host, "git.example.com");
        for setup in [
            &[&["config", "http.proxy", "http://127.0.0.1:9"][..], &["config", "http.sslVerify", "false"]][..],
            &[&["config", "remote.origin.proxy", "http://127.0.0.1:9"]],
            &[&["config", "http.https://git.example.com/.proxy", "http://127.0.0.1:9"]],
            &[&["config", "http.https://git.example.com/.sslVerify", "false"]],
        ] {
            let (_d, got) = sign_in_repo(setup);
            let err = got.unwrap_err();
            assert!(err.contains("network settings (proxy or TLS"), "{setup:?}: {err}");
        }
    }

    #[test]
    fn signing_in_is_refused_unless_every_remote_is_on_an_approved_host() {
        let (_d, got) = sign_in_repo(&[&["remote", "add", "second", "https://evil.example.com/x.git"]]);
        assert!(got.unwrap_err().contains("\"second\" is not on an approved host"));
        let (_d, got) = sign_in_repo(&[&["remote", "add", "agent", "ssh://git@evil.example.com/x.git"]]);
        assert!(got.is_err());
        let (_d, got) = sign_in_repo(&[&["config", "url.https://evil.example.com/.insteadOf", "https://git.example.com/"]]);
        assert!(got.unwrap_err().contains("evil.example.com is not on the approved hosts list"), "judged after insteadOf");
        let (_d, got) = sign_in_repo(&[&["remote", "add", "mirror", "https://git.example.com/acme/mirror.git"]]);
        assert!(got.is_ok(), "two remotes on the approved host");
    }

    #[test]
    fn host_list_entries_must_be_plain_lowercase_hostnames() {
        for ok in ["github.com", "git.example.co.uk", "localhost", "a-b.example.com"] {
            assert!(valid_host(ok), "{ok}");
        }
        for bad in ["", "GitHub.com", "https://github.com", "github.com/x", "github.com:443", "u@github.com", "-a.com", "a..com", "a b.com"] {
            assert!(!valid_host(bad), "{bad}");
        }
    }

    #[test]
    fn clean_hosts_lowercases_dedupes_drops_junk_and_caps_at_twenty() {
        let mut hosts: Vec<String> = vec!["GitHub.com".into(), "github.com".into(), "https://x.com".into(), " ok.example.com ".into()];
        assert_eq!(clean_hosts(&hosts), vec!["github.com", "ok.example.com"]);
        hosts = (0..30).map(|i| format!("h{i}.example.com")).collect();
        assert_eq!(clean_hosts(&hosts).len(), 20);
    }

    #[test]
    fn op_reference_needs_vault_item_and_at_most_two_more_parts() {
        for ok in ["op://v/i", "op://v/i/f", "op://v/i/s/f", "op://Private/GitHub/token"] {
            assert!(valid_op_ref(ok), "{ok}");
        }
        let long = format!("op://v/{}", "a".repeat(200));
        for bad in ["", "op://v", "op://v//f", "op://v/i/s/f/x", "https://v/i", "op://v/i f", "op://v/i/ f", long.as_str()] {
            assert!(!valid_op_ref(bad), "{bad}");
        }
    }

    #[test]
    fn a_host_off_the_list_gets_no_credential_and_runs_nothing() {
        let mut f = Fake::default();
        f.vars.insert("GH_TOKEN".into(), "tok".into());
        f.commands.insert("gh".into(), Ok("tok2".into()));
        let o = acquire(&cfg(), &https("gitlab.example.com"), &f);
        assert!(o.credential.is_none() && o.attempts.is_empty());
        assert!(f.ran.borrow().is_empty());
        assert!(!approved(&cfg(), "gitlab.example.com") && approved(&cfg(), "github.com"));
    }

    #[test]
    fn routes_run_in_order_and_the_first_success_stops_the_rest() {
        let mut f = Fake::default();
        f.vars.insert("GITHUB_TOKEN".into(), "env-tok".into());
        f.commands.insert("gh".into(), Ok("gh-tok".into()));
        let o = acquire(&cfg(), &https("github.com"), &f);
        assert_eq!(token_of(&o).as_deref(), Some("env-tok"));
        assert!(f.ran.borrow().is_empty());

        let mut f = Fake::default();
        f.commands.insert("gh".into(), Ok("gh-tok\n".into()));
        f.commands.insert("op".into(), Ok("op-tok".into()));
        let o = acquire(&cfg(), &https("github.com"), &f);
        assert_eq!(token_of(&o).as_deref(), Some("gh-tok"));
        assert_eq!(*f.ran.borrow(), vec!["gh auth token --hostname github.com"]);

        let mut f = Fake::default();
        f.commands.insert("gh".into(), Err("gh exited with exit status: 1".into()));
        f.commands.insert("op".into(), Ok("op-tok".into()));
        let o = acquire(&cfg(), &https("github.com"), &f);
        assert_eq!(token_of(&o).as_deref(), Some("op-tok"));
        assert_eq!(*f.ran.borrow(), vec!["gh auth token --hostname github.com", "op read op://Private/GitHub/token"]);
        let routes: Vec<_> = o.attempts.iter().map(|a| (a.route, a.ok)).collect();
        assert_eq!(routes, vec![(Route::Env, false), (Route::Gh, false), (Route::Op, true)]);
    }

    #[test]
    fn an_ssh_remote_uses_only_the_agent_and_an_https_remote_never_does() {
        let sock = PathBuf::from("/home/demo/.1password/agent.sock");
        let mut f = Fake::default();
        f.sockets.push(sock.clone());
        f.vars.insert("GH_TOKEN".into(), "tok".into());
        let ssh = RemoteTarget { scheme: Scheme::Ssh, host: "github.com".into() };
        let o = acquire(&cfg(), &ssh, &f);
        assert!(matches!(o.credential, Some((Route::SshAgent, Credential::SshSock(ref p))) if *p == sock));
        let o = acquire(&cfg(), &https("github.com"), &f);
        assert_eq!(token_of(&o).as_deref(), Some("tok"));
        let mut c = cfg();
        c.env = false;
        c.gh = false;
        c.op = false;
        assert!(acquire(&c, &https("github.com"), &f).credential.is_none());
    }

    #[test]
    fn the_group_container_socket_is_found_when_present() {
        let mut f = Fake::default();
        f.sockets.push(PathBuf::from("/home/demo/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"));
        let ssh = RemoteTarget { scheme: Scheme::Ssh, host: "github.com".into() };
        assert!(acquire(&cfg(), &ssh, &f).credential.is_some());
        assert!(acquire(&cfg(), &ssh, &Fake::default()).credential.is_none());
    }

    #[test]
    fn with_no_route_configured_nothing_runs_and_the_message_says_so() {
        let f = Fake::default();
        let c = AuthConfig { hosts: vec!["github.com".into()], ..Default::default() };
        let o = acquire(&c, &https("github.com"), &f);
        assert!(o.credential.is_none() && o.attempts.is_empty() && f.ran.borrow().is_empty());
        assert_eq!(describe(&o.attempts), "No sign-in route is enabled for this remote.");
    }

    #[test]
    fn an_invalid_op_reference_never_reaches_op() {
        let f = Fake::default();
        let c = AuthConfig { op: true, op_ref: "op://v".into(), hosts: vec!["github.com".into()], ..Default::default() };
        let o = acquire(&c, &https("github.com"), &f);
        assert!(f.ran.borrow().is_empty());
        assert_eq!(o.attempts[0].detail, "no valid op:// reference is set");
    }

    #[test]
    fn tokens_must_be_one_printable_line() {
        assert!(clean_token(" abc123\n").is_some());
        for bad in ["", "  ", "a b", "a\nb", &"x".repeat(513)] {
            assert!(clean_token(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn the_token_is_in_the_child_environment_only_and_the_helper_is_scoped_to_the_host() {
        let mut f = Fake::default();
        f.vars.insert("GH_TOKEN".into(), "s3cret-token".into());
        let target = https("github.com");
        let o = acquire(&cfg(), &target, &f);
        let (_, cred) = o.credential.as_ref().unwrap();
        let x = extras_for(cred, &target);
        assert_eq!(x.env, vec![(TOKEN_ENV.to_string(), "s3cret-token".to_string())]);
        assert!(x.config.iter().all(|c| !c.contains("s3cret")));
        assert_eq!(x.config[0], "credential.helper=");
        assert!(x.config[1].starts_with("credential.https://github.com.helper=!"));
        assert!(x.config[1].contains(&format!("${TOKEN_ENV}")));
        assert!(x.config.contains(&"http.followRedirects=false".to_string()));
        let shown = format!("{o:?} {}", describe(&o.attempts));
        assert!(!shown.contains("s3cret"), "{shown}");
    }

    #[test]
    fn failure_details_name_each_route_without_any_token() {
        let mut f = Fake::default();
        f.vars.insert("GH_TOKEN".into(), "bad token".into());
        f.commands.insert("gh".into(), Err("gh exited with exit status: 1".into()));
        f.commands.insert("op".into(), Ok("   ".into()));
        let o = acquire(&cfg(), &https("github.com"), &f);
        let d = describe(&o.attempts);
        assert_eq!(
            d,
            "Sign-in routes tried:\n- environment token: GH_TOKEN is not a usable token\n- GitHub CLI: gh exited with exit status: 1\n- 1Password item: op returned no usable token"
        );
        assert!(!d.contains("bad token"));
    }

    #[test]
    fn route_tests_report_without_showing_the_token_and_respect_the_host_list() {
        let mut f = Fake::default();
        f.vars.insert("GH_TOKEN".into(), "s3cret".into());
        let (ok, msg) = test_route(Route::Env, &cfg(), &https("github.com"), &f);
        assert!(ok && msg == "token present");
        let (ok, msg) = test_route(Route::Gh, &cfg(), &https("github.com"), &f);
        assert!(!ok && !msg.contains("s3cret"));
        let (ok, msg) = test_route(Route::Env, &cfg(), &https("other.example.com"), &f);
        assert!(!ok && msg.contains("approved"));
        assert!(f.ran.borrow().iter().all(|c| c.starts_with("gh ")));
    }

    #[test]
    fn git_gives_the_token_to_the_scoped_host_only() {
        use std::io::Write;
        let target = https("github.com");
        let x = extras_for(&Credential::Token(Secret(b"s3cret".to_vec())), &target);
        let fill = |host: &str| {
            let mut c = Command::new("git");
            for kv in &x.config {
                c.arg("-c").arg(kv);
            }
            c.args(["credential", "fill"]).env("GIT_TERMINAL_PROMPT", "0").env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", "/dev/null");
            for (k, v) in &x.env {
                c.env(k, v);
            }
            let mut child = c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
            child.stdin.take().unwrap().write_all(format!("protocol=https\nhost={host}\n\n").as_bytes()).unwrap();
            String::from_utf8_lossy(&child.wait_with_output().unwrap().stdout).into_owned()
        };
        let out = fill("github.com");
        assert!(out.contains("username=x-access-token") && out.contains("password=s3cret"), "{out}");
        assert!(!fill("evil.example.com").contains("s3cret"));
    }
}
