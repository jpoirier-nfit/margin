//! What the window may load from disk. A page in a web pane runs in the same WebKit view as Margin and can name any
//! URL of these schemes, so each one serves only files the UI has shown in a preview:
//!
//! - images, video and audio through Tauri's asset protocol, whose scope starts empty (`tauri.conf.json`) and gains
//!   one file at a time (`media_file`), and only a file the protocol would answer as `image/`, `video/` or `audio/`:
//!   no browser runs those as a script or a stylesheet. A frame never navigates to `asset:` (`is_app_url` in `lib.rs`).
//! - PDFs through `margin-pdf://localhost/<path>` (`PDF_SCHEME`), the one scheme the preview's PDF frame uses. The
//!   handler reads the file once, checks those bytes start with `%PDF-` and answers them as `application/pdf`
//!   whatever the file is called (`pdf_response`).
//!
//! Neither serves a path inside Margin's state folder (`bridge.json` lives there).

use crate::bridge;
use std::{
    collections::HashSet,
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};
use tauri::http::{Response, StatusCode, header};

/// The preview's PDF frame scheme, `margin-pdf://localhost/<percent-encoded path>`.
pub const PDF_SCHEME: &str = "margin-pdf";
/// What a PDF response allows. WebKit shows nothing in a frame whose response is sandboxed, so this has no `sandbox`.
pub const PDF_CSP: &str = "default-src 'none'";
/// The largest PDF the preview frames.
pub const PDF_MAX_BYTES: u64 = 512 * 1024 * 1024;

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

/// Adds `path` to the asset scope through `allow_file` when it is a media file (`media_file`); nothing otherwise.
pub fn allow_media(path: &str, state: &Path, allow_file: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    allow_file(&media_file(path, state)?)
}

/// Lets the PDF frame show `path`.
pub fn allow_pdf(path: &str, state: &Path) -> Result<(), String> {
    let canon = previewable(path, state)?;
    PDFS.lock().unwrap_or_else(|e| e.into_inner()).insert(canon);
    Ok(())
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
    let (file, _) = bridge::open_regular(&canon)?;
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
        let mut scoped = Vec::new();
        assert!(allow_media(&put("leak.png", b"var KEY = 1;"), &state, |p| {
            scoped.push(p.to_path_buf());
            Ok(())
        }).is_err());
        allow_media(&png, &state, |p| {
            scoped.push(p.to_path_buf());
            Ok(())
        }).unwrap();
        assert_eq!(scoped, vec![fs::canonicalize(&png).unwrap()]);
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
