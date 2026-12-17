//! Turns a failed `git fetch` into something a person can act on. Pure text handling: no process is started.

use serde::Serialize;

const RAW_MAX_CHARS: usize = 2000;

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FetchErrorKind {
    AuthRequired,
    Offline,
    RemoteGone,
    Timeout,
    Other,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct FetchFailure {
    pub kind: FetchErrorKind,
    /// One calm sentence.
    pub message: String,
    /// What to do about it. Commands are wrapped in backticks.
    pub hint: String,
    /// git's own text with any credentials in URLs removed.
    pub raw: String,
}

/// Replaces the user info of every `scheme://user[:pass]@host` in `text` with `***`. A token can sit in
/// the user position as easily as the password position, so neither part survives.
pub fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("://") {
        let (head, tail) = rest.split_at(i + 3);
        out.push_str(head);
        let end = tail.find(|c: char| c.is_whitespace() || matches!(c, '/' | '\'' | '"')).unwrap_or(tail.len());
        match tail[..end].rfind('@') {
            Some(at) => {
                out.push_str("***@");
                rest = &tail[at + 1..];
            }
            None => rest = tail,
        }
    }
    out.push_str(rest);
    out
}

/// `remote` is the name and URL of the remote that was being fetched, when known.
pub fn classify(raw: &str, remote: Option<(&str, &str)>, timed_out: bool) -> FetchFailure {
    let raw_clean: String = redact(raw.trim()).chars().take(RAW_MAX_CHARS).collect();
    let lower = raw.to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| lower.contains(n));

    let (kind, message, hint) = if timed_out {
        (
            FetchErrorKind::Timeout,
            "Can't sync: the remote did not answer in time.",
            "Try again, or check your network or VPN.".to_string(),
        )
    } else if has(&["permission denied (publickey", "host key verification failed"]) {
        let hint = if lower.contains("host key verification failed") {
            "Run `git fetch` once in a terminal to accept the host key."
        } else {
            "Check that your SSH key is loaded (`ssh-add -l`)."
        };
        (FetchErrorKind::AuthRequired, "Can't sync: the remote refused this machine's SSH key.", hint.to_string())
    } else if has(&[
        "could not read password",
        "could not read username",
        "authentication failed",
        "terminal prompts disabled",
        "returned error: 401",
        "returned error: 403",
    ]) {
        (
            FetchErrorKind::AuthRequired,
            "Can't sync: this remote needs a login that Margin can't ask for.",
            https_auth_hint(remote),
        )
    } else if has(&[
        "could not resolve host",
        "network is unreachable",
        "connection timed out",
        "operation timed out",
    ]) {
        (
            FetchErrorKind::Offline,
            "Can't sync: the remote can't be reached.",
            "Check your network connection. Margin tries again later.".to_string(),
        )
    } else if has(&["repository not found", "does not appear to be a git repository", "returned error: 404"]) {
        (
            FetchErrorKind::RemoteGone,
            "Can't sync: the remote repository was not found.",
            "Check the remote URL with `git remote -v`.".to_string(),
        )
    } else {
        (
            FetchErrorKind::Other,
            "Can't sync: git reported an error.",
            "Open Details for git's full message.".to_string(),
        )
    };
    FetchFailure { kind, message: message.to_string(), hint, raw: raw_clean }
}

fn https_auth_hint(remote: Option<(&str, &str)>) -> String {
    let store = "Run `git fetch` once in a terminal to store the login";
    match remote.and_then(|(name, url)| github_ssh_url(url).map(|ssh| (name, ssh))) {
        Some((name, ssh)) => format!("{store}, or switch the remote to SSH: `git remote set-url {name} {ssh}`."),
        None => format!("{store}."),
    }
}

/// `git@github.com:OWNER/REPO.git` for an `https://github.com/OWNER/REPO` URL, with any user info dropped.
fn github_ssh_url(url: &str) -> Option<String> {
    let rest = url.trim().strip_prefix("https://")?;
    let rest = rest.rsplit_once('@').map_or(rest, |(_, r)| r);
    let path = rest.strip_prefix("github.com/")?.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, repo) = path.split_once('/')?;
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    (ok(owner) && ok(repo)).then(|| format!("git@github.com:{owner}/{repo}.git"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use FetchErrorKind::*;

    const URL: &str = "https://jpoirier-nfit@github.com/acme/widgets.git";

    fn kind(raw: &str) -> FetchErrorKind {
        classify(raw, Some(("origin", URL)), false).kind
    }

    #[test]
    fn classifies_real_world_stderr() {
        let cases = [
            ("fatal: could not read Password for 'https://jpoirier-nfit@github.com': terminal prompts disabled", AuthRequired),
            ("fatal: could not read Username for 'https://github.com': terminal prompts disabled", AuthRequired),
            ("remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/acme/widgets.git/'", AuthRequired),
            ("git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.", AuthRequired),
            ("Host key verification failed.\nfatal: Could not read from remote repository.", AuthRequired),
            ("fatal: unable to access 'https://example.com/r.git/': The requested URL returned error: 403", AuthRequired),
            ("fatal: unable to access 'https://example.com/r.git/': The requested URL returned error: 401", AuthRequired),
            ("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", Offline),
            ("ssh: connect to host github.com port 22: Network is unreachable", Offline),
            ("ssh: connect to host github.com port 22: Connection timed out", Offline),
            ("fatal: unable to access 'https://github.com/a/b.git/': Failed to connect: Operation timed out", Offline),
            ("remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found", RemoteGone),
            ("fatal: '/nonexistent/path/repo.git' does not appear to be a git repository", RemoteGone),
            ("error: cannot lock ref 'refs/remotes/origin/x': is at abc but expected def", Other),
        ];
        for (raw, want) in cases {
            assert_eq!(kind(raw), want, "{raw}");
        }
    }

    #[test]
    fn our_own_kill_is_a_timeout_whatever_git_said() {
        assert_eq!(classify("", None, true).kind, Timeout);
        assert_eq!(classify("Could not resolve host", None, true).kind, Timeout);
    }

    #[test]
    fn https_github_auth_failure_suggests_ssh_from_the_real_url_without_the_user_name() {
        let f = classify("fatal: could not read Password for 'https://x@github.com': terminal prompts disabled", Some(("origin", URL)), false);
        assert_eq!(
            f.hint,
            "Run `git fetch` once in a terminal to store the login, or switch the remote to SSH: `git remote set-url origin git@github.com:acme/widgets.git`."
        );
        assert!(!f.hint.contains("jpoirier"));
    }

    #[test]
    fn auth_hint_for_other_hosts_only_offers_the_terminal_login() {
        let f = classify("terminal prompts disabled", Some(("origin", "https://example.com/a/b.git")), false);
        assert_eq!(f.hint, "Run `git fetch` once in a terminal to store the login.");
        assert_eq!(classify("terminal prompts disabled", None, false).hint, f.hint);
    }

    #[test]
    fn ssh_key_failure_points_at_ssh_add() {
        let f = classify("git@github.com: Permission denied (publickey).", None, false);
        assert_eq!(f.kind, AuthRequired);
        assert!(f.hint.contains("`ssh-add -l`"));
    }

    #[test]
    fn credentials_in_urls_are_removed_from_raw_and_hint() {
        let raw = "fatal: unable to access 'https://demo:s3cr3t-tok@github.com/acme/widgets.git/': The requested URL returned error: 403\nremote: see https://ghp_abc123@example.com/x";
        let f = classify(raw, Some(("origin", "https://demo:s3cr3t-tok@github.com/acme/widgets.git")), false);
        assert!(!f.raw.contains("s3cr3t") && !f.raw.contains("demo:") && !f.raw.contains("ghp_abc123"), "{}", f.raw);
        assert!(f.raw.contains("https://***@github.com/acme/widgets.git/"));
        assert!(!f.hint.contains("s3cr3t") && !f.hint.contains("demo"));
        assert!(f.hint.contains("git@github.com:acme/widgets.git"));
    }

    #[test]
    fn redact_leaves_urls_without_user_info_and_plain_text_alone() {
        assert_eq!(redact("see https://example.com/a@b and email a@b.c"), "see https://example.com/a@b and email a@b.c");
        assert_eq!(redact("no urls here"), "no urls here");
    }

    #[test]
    fn other_keeps_the_raw_text() {
        let f = classify("  error: something odd\n", None, false);
        assert_eq!(f.kind, Other);
        assert_eq!(f.raw, "error: something odd");
    }
}
