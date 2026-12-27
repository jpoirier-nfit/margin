//! The home folder and Margin's own state and cache folders, for macOS and Windows. The rules take the
//! system and the variable lookup as arguments, so both sets are tested on either system.

use std::{ffi::OsString, path::PathBuf};

#[derive(Clone, Copy)]
enum Os {
    Mac,
    Windows,
}

/// Anything that is not Windows keeps the macOS rules.
const OS: Os = if cfg!(windows) { Os::Windows } else { Os::Mac };

type Vars<'a> = &'a dyn Fn(&str) -> Option<OsString>;

fn env(name: &str) -> Option<OsString> {
    std::env::var_os(name)
}

/// The home folder as the system gives it: not checked, not canonical. None when it is unset.
pub fn home() -> Option<PathBuf> {
    home_from(OS, &env)
}

/// `home` as text; empty when it is unset or not valid Unicode.
pub fn home_text() -> String {
    home_text_from(OS, &env)
}

/// Where Margin keeps its state, the bridge token included.
pub fn state_dir() -> PathBuf {
    state_dir_from(OS, &env)
}

pub fn cache_dir() -> PathBuf {
    cache_dir_from(OS, &env)
}

/// `HOME` is not read on Windows: Git Bash sets it, sometimes in a form Windows calls cannot open.
fn home_from(os: Os, var: Vars) -> Option<PathBuf> {
    let name = match os {
        Os::Mac => "HOME",
        Os::Windows => "USERPROFILE",
    };
    var(name).map(PathBuf::from)
}

fn home_text_from(os: Os, var: Vars) -> String {
    home_from(os, var).and_then(|h| h.into_os_string().into_string().ok()).unwrap_or_default()
}

fn state_dir_from(os: Os, var: Vars) -> PathBuf {
    match os {
        Os::Mac => PathBuf::from(home_text_from(os, var)).join("Library/Application Support/Margin"),
        Os::Windows => local_app_data(var).join("Margin"),
    }
}

fn cache_dir_from(os: Os, var: Vars) -> PathBuf {
    match os {
        Os::Mac => PathBuf::from(home_text_from(os, var)).join("Library/Caches/Margin"),
        Os::Windows => local_app_data(var).join("Margin").join("Cache"),
    }
}

/// The per-user folder that stays on this machine, so the bridge token does not roam.
fn local_app_data(var: Vars) -> PathBuf {
    match var("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        Some(v) => PathBuf::from(v),
        None => home_from(Os::Windows, var).unwrap_or_default().join("AppData").join("Local"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<OsString> {
        move |name| pairs.iter().find(|(k, _)| *k == name).map(|(_, v)| OsString::from(*v))
    }

    #[test]
    fn mac_folders_are_under_home_and_ignore_windows_variables() {
        let v = vars(&[("HOME", "/Users/me"), ("USERPROFILE", "/wrong"), ("LOCALAPPDATA", "/wrong")]);
        assert_eq!(home_from(Os::Mac, &v), Some(PathBuf::from("/Users/me")));
        assert_eq!(home_text_from(Os::Mac, &v), "/Users/me");
        assert_eq!(state_dir_from(Os::Mac, &v).to_str(), Some("/Users/me/Library/Application Support/Margin"));
        assert_eq!(cache_dir_from(Os::Mac, &v).to_str(), Some("/Users/me/Library/Caches/Margin"));
    }

    #[test]
    fn mac_without_home_gives_the_same_relative_folders_as_before() {
        let v = vars(&[]);
        assert_eq!(home_from(Os::Mac, &v), None);
        assert_eq!(home_text_from(Os::Mac, &v), "");
        assert_eq!(state_dir_from(Os::Mac, &v).to_str(), Some("Library/Application Support/Margin"));
        assert_eq!(cache_dir_from(Os::Mac, &v).to_str(), Some("Library/Caches/Margin"));
    }

    /// The right-hand sides are the expressions this module replaced.
    #[cfg(target_os = "macos")]
    #[test]
    fn this_mac_s_folders_match_the_expressions_they_replaced() {
        let old = std::env::var("HOME").unwrap_or_default();
        assert_eq!(home(), std::env::var_os("HOME").map(PathBuf::from));
        assert_eq!(home_text(), old);
        assert_eq!(state_dir(), std::path::Path::new(&old).join("Library/Application Support/Margin"));
        assert_eq!(cache_dir(), std::path::Path::new(&old).join("Library/Caches/Margin"));
    }

    #[test]
    fn windows_folders_use_the_profile_and_local_app_data_not_home() {
        let v = vars(&[
            ("HOME", "/c/Users/me"),
            ("USERPROFILE", r"C:\Users\me"),
            ("LOCALAPPDATA", r"D:\Local"),
        ]);
        assert_eq!(home_from(Os::Windows, &v), Some(PathBuf::from(r"C:\Users\me")));
        assert_eq!(home_text_from(Os::Windows, &v), r"C:\Users\me");
        assert_eq!(state_dir_from(Os::Windows, &v), PathBuf::from(r"D:\Local").join("Margin"));
        assert_eq!(cache_dir_from(Os::Windows, &v), PathBuf::from(r"D:\Local").join("Margin").join("Cache"));
    }

    #[test]
    fn windows_without_local_app_data_falls_back_to_the_profile() {
        let local = PathBuf::from(r"C:\Users\me").join("AppData").join("Local");
        let unset = vars(&[("USERPROFILE", r"C:\Users\me")]);
        assert_eq!(state_dir_from(Os::Windows, &unset), local.join("Margin"));
        let empty = vars(&[("USERPROFILE", r"C:\Users\me"), ("LOCALAPPDATA", "")]);
        assert_eq!(cache_dir_from(Os::Windows, &empty), local.join("Margin").join("Cache"));
    }
}
