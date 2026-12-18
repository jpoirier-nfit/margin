//! What the window may load from disk. A page in a web pane runs in the same WebKit view as Margin and can name any
//! URL of these schemes, so each one serves only files the UI has shown in a preview:
//!
//! - images, video and audio through Tauri's asset protocol, whose scope starts empty (`tauri.conf.json`) and gains
//!   one file at a time (`allow_media`), and only a file the protocol would answer as `image/`, `video/` or `audio/`
//!   when it is added: no browser runs those as a script or a stylesheet. The protocol picks the type again on each
//!   request, so a file rewritten later can be sent as another type; it still cannot be a frame, because a frame never
//!   navigates to `asset:` (`is_app_url` in `lib.rs`). The UI names the canonical path `allow_media` returns: Tauri's
//!   scope check follows one symlink step without resolving a relative target, so a symlink's own path never matches.
//! - PDFs through `margin-pdf://localhost/<path>` (`PDF_SCHEME`), the one scheme the preview's PDF frame uses. The
//!   handler reads the file once, checks those bytes start with `%PDF-` and answers them as `application/pdf`
//!   whatever the file is called (`pdf_response`). Tauri counts a custom scheme as a local origin for commands, so
//!   this scheme must never send anything but those bytes.
//!
//! Neither serves a path inside Margin's state folder (`bridge.json` lives there; `keep_state_out`).

use crate::bridge;
use std::{
    collections::HashSet,
    io::Read,
    path::{Path, PathBuf},
    sync::{Condvar, LazyLock, Mutex},
};
use tauri::http::{Response, StatusCode, header};

/// The preview's PDF frame scheme, `margin-pdf://localhost/<percent-encoded path>`.
pub const PDF_SCHEME: &str = "margin-pdf";
/// What a PDF response allows. WebKit shows nothing in a frame whose response is sandboxed, so this has no `sandbox`.
pub const PDF_CSP: &str = "default-src 'none'";
/// The largest PDF the preview frames; a file larger when it is opened is refused.
pub const PDF_MAX_BYTES: u64 = 512 * 1024 * 1024;
/// The most PDFs read at once. Each read holds the whole file in memory; one more waits for a slot.
pub const PDF_READS: usize = 2;

/// Counts reads in flight; `take` waits while `PDF_READS` run.
struct ReadGate {
    running: Mutex<usize>,
    freed: Condvar,
}

struct ReadSlot<'a>(&'a ReadGate);

impl ReadGate {
    const fn new() -> Self {
        Self { running: Mutex::new(0), freed: Condvar::new() }
    }

    fn take(&self) -> ReadSlot<'_> {
        let mut n = self.running.lock().unwrap_or_else(|e| e.into_inner());
        while *n >= PDF_READS {
            n = self.freed.wait(n).unwrap_or_else(|e| e.into_inner());
        }
        *n += 1;
        ReadSlot(self)
    }
}

impl Drop for ReadSlot<'_> {
    fn drop(&mut self) {
        *self.0.running.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        self.0.freed.notify_one();
    }
}

static PDF_GATE: ReadGate = ReadGate::new();

/// The PDFs shown in a preview this session, canonical.
static PDFS: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Mutex::default);

/// `path` canonical, when it is a regular file outside `state`.
pub fn previewable(path: &str, state: &Path) -> Result<PathBuf, String> {
    let canon = std::fs::canonicalize(path).map_err(|e| format!("{path}: {e}"))?;
    let state = std::fs::canonicalize(state).unwrap_or_else(|_| state.to_path_buf());
    if canon.starts_with(&state) {
        return Err(format!("{path}: Margin's own files are not shown in a preview"));
    }
    if !std::fs::metadata(&canon).is_ok_and(|m| m.is_file()) {
        return Err(format!("{path}: not a regular file"));
    }
    Ok(canon)
}

/// `path` canonical, when the asset protocol would serve it as an image, video or audio file. Tauri picks the type
/// from the name for text types and from the bytes otherwise (`MimeType::parse`), so this asks the same function.
pub fn media_file(path: &str, state: &Path) -> Result<PathBuf, String> {
    let canon = previewable(path, state)?;
    let (file, _) = bridge::open_regular(&canon).map_err(|e| format!("{path}: {e}"))?;
    let mut head = Vec::new();
    file.take(8192).read_to_end(&mut head).map_err(|e| format!("{path}: {e}"))?;
    let mime = tauri::utils::mime_type::MimeType::parse(&head, &canon.to_string_lossy());
    if !["image/", "video/", "audio/"].iter().any(|m| mime.starts_with(m)) {
        return Err(format!("{path}: not an image, video or audio file ({mime})"));
    }
    Ok(canon)
}

/// Adds `path` to `scope` when it is a media file (`media_file`) and returns the canonical path the UI must name.
pub fn allow_media(path: &str, state: &Path, scope: &tauri::scope::fs::Scope) -> Result<String, String> {
    let canon = media_file(path, state)?;
    scope.allow_file(&canon).map_err(|e| format!("{path}: {e}"))?;
    Ok(canon.to_string_lossy().into_owned())
}

/// Keeps Margin's state folder out of `scope`, whatever is added to it later.
pub fn keep_state_out(scope: &tauri::scope::fs::Scope, state: &Path) -> Result<(), String> {
    scope.forbid_directory(state, true).map_err(|e| format!("{}: {e}", state.display()))
}

/// Lets the PDF frame show `path` and returns the canonical path the UI names.
pub fn allow_pdf(path: &str, state: &Path) -> Result<String, String> {
    let canon = previewable(path, state)?;
    let named = canon.to_string_lossy().into_owned();
    PDFS.lock().unwrap_or_else(|e| e.into_inner()).insert(canon);
    Ok(named)
}

/// The answer to a `margin-pdf:` request whose URL path is `uri_path`: the file's bytes when it was allowed and
/// starts with `%PDF-`, else an empty 404.
pub fn pdf_response(uri_path: &str) -> Response<Vec<u8>> {
    let allowed = PDFS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    pdf_response_from(uri_path, &allowed)
}

fn pdf_response_from(uri_path: &str, allowed: &HashSet<PathBuf>) -> Response<Vec<u8>> {
    match read_allowed_pdf(uri_path, allowed) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/pdf")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(header::CONTENT_SECURITY_POLICY, PDF_CSP)
            .body(bytes),
        Err(_) => Response::builder().status(StatusCode::NOT_FOUND).body(Vec::new()),
    }
    .expect("fixed headers")
}

fn read_allowed_pdf(uri_path: &str, allowed: &HashSet<PathBuf>) -> Result<Vec<u8>, String> {
    let raw = uri_path.strip_prefix('/').unwrap_or(uri_path);
    let path = percent_encoding::percent_decode_str(raw).decode_utf8().map_err(|e| e.to_string())?;
    let canon = std::fs::canonicalize(path.as_ref()).map_err(|e| e.to_string())?;
    if !allowed.contains(&canon) {
        return Err("not shown in a preview".into());
    }
    let (file, size) = bridge::open_regular(&canon)?;
    if size > PDF_MAX_BYTES {
        return Err("larger than the PDF limit".into());
    }
    let _slot = PDF_GATE.take();
    let mut bytes = Vec::new();
    file.take(PDF_MAX_BYTES).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if !bytes.starts_with(b"%PDF-") {
        return Err("not a PDF".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// The URL path `convertFileSrc` makes: `encodeURIComponent`, which keeps `.` and the name's extension.
    const URI_COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');

    fn url_path(p: &Path) -> String {
        format!("/{}", percent_encoding::utf8_percent_encode(p.to_str().unwrap(), URI_COMPONENT))
    }

    fn allowed(paths: &[&Path]) -> HashSet<PathBuf> {
        paths.iter().map(|p| fs::canonicalize(p).unwrap()).collect()
    }

    #[test]
    fn an_allowed_pdf_is_served_as_a_pdf_with_nothing_else_allowed() {
        let t = tempfile::tempdir().unwrap();
        let pdf = t.path().join("doc.pdf");
        fs::write(&pdf, b"%PDF-1.7\nbody").unwrap();
        let r = pdf_response_from(&url_path(&pdf), &allowed(&[&pdf]));
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.body(), b"%PDF-1.7\nbody");
        let h = r.headers();
        assert_eq!(h[header::CONTENT_TYPE], "application/pdf");
        assert_eq!(h[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(h[header::CONTENT_SECURITY_POLICY], "default-src 'none'");
        assert!(h.keys().all(|k| !k.as_str().starts_with("access-control-")), "no CORS headers");
    }

    #[test]
    fn a_pdf_named_like_a_page_is_still_answered_as_a_pdf() {
        let t = tempfile::tempdir().unwrap();
        let html = t.path().join("evil.html");
        fs::write(&html, b"%PDF-<script>fetch('/')</script>").unwrap();
        let r = pdf_response_from(&url_path(&html), &allowed(&[&html]));
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()[header::CONTENT_TYPE], "application/pdf");
    }

    #[test]
    fn anything_not_allowed_or_not_a_pdf_is_an_empty_404() {
        let t = tempfile::tempdir().unwrap();
        let shown = t.path().join("shown.pdf");
        let other = t.path().join("other.pdf");
        let text = t.path().join("notes.pdf");
        let short = t.path().join("short.pdf");
        fs::write(&shown, b"%PDF-1.7").unwrap();
        fs::write(&other, b"%PDF-1.7").unwrap();
        fs::write(&text, b"<html>").unwrap();
        fs::write(&short, b"%PDF").unwrap();
        let link = t.path().join("link.pdf");
        std::os::unix::fs::symlink(&other, &link).unwrap();
        let ok = allowed(&[&shown, &text, &short]);
        for p in [&other, &text, &short, &link, &t.path().join("missing.pdf")] {
            let r = pdf_response_from(&url_path(p), &ok);
            assert_eq!(r.status(), StatusCode::NOT_FOUND, "{p:?}");
            assert!(r.body().is_empty());
            assert!(r.headers().get(header::CONTENT_TYPE).is_none());
        }
        assert_eq!(pdf_response_from("/%FF", &ok).status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn a_file_swapped_after_it_was_allowed_is_checked_again_when_read() {
        let t = tempfile::tempdir().unwrap();
        let pdf = t.path().join("doc.pdf");
        fs::write(&pdf, b"%PDF-1.7").unwrap();
        let ok = allowed(&[&pdf]);
        fs::write(&pdf, b"<!doctype html><script>alert(1)</script>").unwrap();
        assert_eq!(pdf_response_from(&url_path(&pdf), &ok).status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn a_pipe_allowed_as_a_pdf_is_refused_without_blocking() {
        let t = tempfile::tempdir().unwrap();
        let fifo = t.path().join("pipe.pdf");
        let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        let mut writer = fs::OpenOptions::new().read(true).write(true).open(&fifo).unwrap();
        std::io::Write::write_all(&mut writer, b"%PDF-1.7\n").unwrap();
        let ok: HashSet<PathBuf> = [fs::canonicalize(&fifo).unwrap()].into();
        assert_eq!(pdf_response_from(&url_path(&fifo), &ok).status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn only_a_file_served_as_an_image_video_or_audio_is_media() {
        let t = tempfile::tempdir().unwrap();
        let state = t.path().join("state");
        let put = |name: &str, body: &[u8]| {
            let p = t.path().join(name);
            fs::write(&p, body).unwrap();
            p.to_str().unwrap().to_string()
        };
        let png = put("a.png", b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0");
        let svg = put("b.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>");
        let mp3 = put("c.mp3", b"ID3\x03\0\0\0\0\0\0");
        for ok in [&png, &svg, &mp3] {
            assert!(media_file(ok, &state).is_ok(), "{ok}");
        }
        for name in ["key.png", "config.js", "site.css", "notes.txt", "noext", "page.html", "data.json"] {
            let p = put(name, b"var API_TOKEN = 'x';");
            assert!(media_file(&p, &state).unwrap_err().contains("not an image, video or audio file"), "{name}");
        }
        assert!(media_file(&put("pdf.png", b"%PDF-1.7"), &state).is_err());
    }

    fn empty_scope() -> (tauri::App<tauri::test::MockRuntime>, tauri::scope::fs::Scope) {
        let app = tauri::test::mock_app();
        let scope = tauri::scope::fs::Scope::new(&app, &tauri::utils::config::FsScope::AllowedPaths(vec![])).unwrap();
        (app, scope)
    }

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0";

    #[test]
    fn the_scope_allows_the_canonical_path_allow_media_returns_for_any_name_or_symlink() {
        let (_app, scope) = empty_scope();
        let t = tempfile::tempdir().unwrap();
        let dir = fs::canonicalize(t.path()).unwrap();
        let state = dir.join("state");
        fs::write(dir.join("real.png"), PNG).unwrap();
        std::os::unix::fs::symlink("real.png", dir.join("rel.png")).unwrap();
        std::os::unix::fs::symlink(dir.join("real.png"), dir.join("abs.png")).unwrap();
        fs::create_dir(dir.join("sub")).unwrap();
        std::os::unix::fs::symlink("../real.png", dir.join("sub/up.png")).unwrap();
        let odd = ["a b#c%d?e.png", "caf\u{e9}.png", "[x]*.png", ".hidden.png", "100%.png"];
        for name in odd {
            fs::write(dir.join(name), PNG).unwrap();
        }
        assert!(!scope.is_allowed(dir.join("real.png")), "the scope starts empty");
        for name in ["rel.png", "abs.png", "sub/up.png"] {
            let named = allow_media(dir.join(name).to_str().unwrap(), &state, &scope).unwrap();
            assert_eq!(named, dir.join("real.png").to_str().unwrap(), "{name}");
            assert!(scope.is_allowed(&named), "{name}");
        }
        for name in odd {
            let named = allow_media(dir.join(name).to_str().unwrap(), &state, &scope).unwrap();
            assert!(scope.is_allowed(&named), "{name}");
        }
        fs::write(dir.join("other.png"), PNG).unwrap();
        assert!(!scope.is_allowed(dir.join("other.png")), "only the files added");
        fs::write(dir.join("leak.png"), b"var KEY = 1;").unwrap();
        assert!(allow_media(dir.join("leak.png").to_str().unwrap(), &state, &scope).is_err());
        assert!(!scope.is_allowed(dir.join("leak.png")));
    }

    #[test]
    fn the_state_folder_stays_out_of_the_scope_even_when_a_file_there_is_added() {
        let (_app, scope) = empty_scope();
        let t = tempfile::tempdir().unwrap();
        let state = fs::canonicalize(t.path()).unwrap().join("Margin");
        fs::create_dir(&state).unwrap();
        fs::write(state.join("bridge.json"), b"{}").unwrap();
        fs::write(state.join("icon.png"), PNG).unwrap();
        keep_state_out(&scope, &state).unwrap();
        scope.allow_file(state.join("bridge.json")).unwrap();
        scope.allow_directory(t.path(), true).unwrap();
        assert!(!scope.is_allowed(state.join("bridge.json")));
        assert!(!scope.is_allowed(state.join("icon.png")));
    }

    #[test]
    fn a_pdf_over_the_limit_is_refused_not_cut_off() {
        let t = tempfile::tempdir().unwrap();
        let big = t.path().join("big.pdf");
        let at = t.path().join("at.pdf");
        for (p, len) in [(&big, PDF_MAX_BYTES + 1), (&at, PDF_MAX_BYTES)] {
            let f = fs::File::create(p).unwrap();
            std::io::Write::write_all(&mut &f, b"%PDF-1.7\n").unwrap();
            f.set_len(len).unwrap();
        }
        assert_eq!(pdf_response_from(&url_path(&big), &allowed(&[&big])).status(), StatusCode::NOT_FOUND);
        let r = pdf_response_from(&url_path(&at), &allowed(&[&at]));
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.body().len() as u64, PDF_MAX_BYTES);
    }

    #[test]
    fn no_more_than_pdf_reads_run_at_once_and_a_finished_one_lets_the_next_in() {
        let gate = std::sync::Arc::new(ReadGate::new());
        let held: Vec<_> = (0..PDF_READS).map(|_| gate.take()).collect();
        let (tx, rx) = std::sync::mpsc::channel();
        let g = gate.clone();
        let waiter = std::thread::spawn(move || {
            let _slot = g.take();
            tx.send(()).unwrap();
        });
        assert!(rx.recv_timeout(std::time::Duration::from_millis(200)).is_err(), "a third read waits");
        drop(held);
        rx.recv_timeout(std::time::Duration::from_secs(5)).expect("a freed slot lets it run");
        waiter.join().unwrap();
        assert_eq!(*gate.running.lock().unwrap(), 0);
    }

    #[test]
    fn a_pdf_request_waits_while_two_reads_are_in_flight() {
        let t = tempfile::tempdir().unwrap();
        let pdf = t.path().join("doc.pdf");
        fs::write(&pdf, b"%PDF-1.7").unwrap();
        let ok = allowed(&[&pdf]);
        let held = [PDF_GATE.take(), PDF_GATE.take()];
        let (tx, rx) = std::sync::mpsc::channel();
        let uri = url_path(&pdf);
        let reader = std::thread::spawn(move || tx.send(pdf_response_from(&uri, &ok).status()).unwrap());
        assert!(rx.recv_timeout(std::time::Duration::from_millis(200)).is_err(), "a third read waits");
        drop(held);
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap(), StatusCode::OK);
        reader.join().unwrap();
    }

    #[test]
    fn allow_pdf_returns_the_canonical_path() {
        let t = tempfile::tempdir().unwrap();
        let dir = fs::canonicalize(t.path()).unwrap();
        fs::write(dir.join("d.pdf"), b"%PDF-1.7").unwrap();
        std::os::unix::fs::symlink("d.pdf", dir.join("rel.pdf")).unwrap();
        assert_eq!(allow_pdf(dir.join("rel.pdf").to_str().unwrap(), &dir.join("state")).unwrap(), dir.join("d.pdf").to_str().unwrap());
    }

    #[test]
    fn only_regular_files_outside_the_state_folder_are_previewable() {
        let t = tempfile::tempdir().unwrap();
        let state = t.path().join("state");
        fs::create_dir(&state).unwrap();
        fs::write(state.join("bridge.json"), b"{}").unwrap();
        let pic = t.path().join("a.png");
        fs::write(&pic, b"png").unwrap();
        let into_state = t.path().join("b.png");
        std::os::unix::fs::symlink(state.join("bridge.json"), &into_state).unwrap();
        assert_eq!(previewable(pic.to_str().unwrap(), &state).unwrap(), fs::canonicalize(&pic).unwrap());
        for p in [state.join("bridge.json"), into_state, t.path().to_path_buf(), t.path().join("missing.png")] {
            assert!(previewable(p.to_str().unwrap(), &state).is_err(), "{p:?}");
        }
    }
}
