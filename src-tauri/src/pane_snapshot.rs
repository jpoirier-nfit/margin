//! The image behind `margin_pane_snapshot`: WebKit's snapshot of Margin's own web view (`WKWebView
//! takeSnapshotWithConfiguration:completionHandler:`), cut to the box the UI reports for the pane, encoded as
//! PNG. It renders Margin's page itself, so it sees only what that page draws (the pane, its overlays and anything of
//! Margin's own drawn over that box) and never another window or the screen; it needs no Screen Recording permission.
//! Which pane, and that it is one the AI opened or the owner's setting allows any pane, is decided in `pane_control::snapshot` before this runs.

use crate::pane_control::{CAPTURE_TIMEOUT, Capturer, Rect};
use block2::RcBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{Encode, Encoding, class, msg_send};
use std::ffi::c_void;
use std::sync::{Arc, mpsc};
use tauri::{AppHandle, Manager};

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct CGPoint {
    pub(crate) x: f64,
    pub(crate) y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

// SAFETY: the layouts and encodings of CoreGraphics' CGPoint, CGSize and CGRect on 64-bit macOS (CGFloat is double).
unsafe impl Encode for CGPoint {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for CGSize {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for CGRect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
}

/// `NSBitmapImageFileTypePNG`.
const PNG_FILE_TYPE: usize = 4;

type Reply = mpsc::Sender<Result<Vec<u8>, String>>;

/// The capturer `bridge::init` gives the pane state: snapshots of the main window's web view.
pub fn capturer(app: AppHandle) -> Capturer {
    Arc::new(move |rect: Rect, width: f64| capture(&app, rect, width))
}

/// Runs the snapshot on the main thread (`with_webview`) and waits up to `CAPTURE_TIMEOUT` for WebKit's image.
fn capture(app: &AppHandle, rect: Rect, width: f64) -> Result<Vec<u8>, String> {
    let window = app.get_webview_window("main").ok_or("Margin's window is not open")?;
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |webview| {
            // SAFETY: on macOS `inner` is the window's WKWebView, alive while this closure runs on the main thread.
            if let Err(e) = unsafe { start(webview.inner().cast(), rect, width, tx.clone()) } {
                let _ = tx.send(Err(e));
            }
        })
        .map_err(|e| format!("could not reach Margin's page: {e}"))?;
    rx.recv_timeout(CAPTURE_TIMEOUT)
        .map_err(|_| format!("WebKit did not return the snapshot within {} s", CAPTURE_TIMEOUT.as_secs()))?
}

/// Asks the web view for a snapshot of `rect` (its own coordinates: points from its top left, which are CSS pixels at
/// page zoom 1), `width` points wide, after pending screen updates so overlays just drawn are in it.
///
/// # Safety
/// `webview` is a live WKWebView and this runs on the main thread.
unsafe fn start(webview: *mut AnyObject, rect: Rect, width: f64, reply: Reply) -> Result<(), String> {
    // SAFETY: the caller's contract.
    let webview = unsafe { webview.as_ref() }.ok_or("Margin's page has no web view")?;
    let class = AnyClass::get(c"WKSnapshotConfiguration").ok_or("WebKit has no WKSnapshotConfiguration")?;
    let area = CGRect { origin: CGPoint { x: rect.x, y: rect.y }, size: CGSize { width: rect.width, height: rect.height } };
    // SAFETY: WKSnapshotConfiguration's documented properties with their documented types.
    let config: Retained<AnyObject> = unsafe {
        let config: Retained<AnyObject> = msg_send![class, new];
        let _: () = msg_send![&*config, setRect: area];
        let points: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithDouble: width];
        let _: () = msg_send![&*config, setSnapshotWidth: &*points];
        let _: () = msg_send![&*config, setAfterScreenUpdates: Bool::YES];
        config
    };
    let done = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
        // SAFETY: WebKit hands the handler an NSImage or nil, on the main thread.
        let result = match unsafe { image.as_ref() } {
            Some(image) => autoreleasepool(|_| unsafe { png_of(image) }),
            None => Err("WebKit returned no snapshot".to_string()),
        };
        let _ = reply.send(result);
    });
    // SAFETY: takeSnapshotWithConfiguration:completionHandler: takes a configuration and a block of (NSImage *, NSError *).
    unsafe {
        let _: () = msg_send![webview, takeSnapshotWithConfiguration: &*config, completionHandler: &*done];
    }
    Ok(())
}

/// The NSImage as PNG bytes, through its TIFF data and a bitmap image rep.
///
/// # Safety
/// `image` is an NSImage.
unsafe fn png_of(image: &AnyObject) -> Result<Vec<u8>, String> {
    // SAFETY: NSImage, NSBitmapImageRep, NSDictionary and NSData methods with their documented types.
    unsafe {
        let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
        let tiff = tiff.ok_or("the snapshot has no bitmap")?;
        let rep: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff];
        let rep = rep.ok_or("the snapshot's bitmap could not be read")?;
        let properties: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
        let png: Option<Retained<AnyObject>> = msg_send![&*rep, representationUsingType: PNG_FILE_TYPE, properties: &*properties];
        let png = png.ok_or("the snapshot could not be encoded as PNG")?;
        let len: usize = msg_send![&*png, length];
        let bytes: *const c_void = msg_send![&*png, bytes];
        if bytes.is_null() || len == 0 {
            return Err("the snapshot's PNG is empty".into());
        }
        Ok(std::slice::from_raw_parts(bytes.cast::<u8>(), len).to_vec())
    }
}
