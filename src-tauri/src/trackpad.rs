//! Two-finger trackpad scrolls over Margin's window, for the swipes in panes that show a file (macOS only).
//!
//! A page gets wheel events that do not say whether fingers are on the trackpad. AppKit's `NSEvent` does: `phase` for the
//! fingers (rest, move, lift) and `momentumPhase` for the glide after them. A local event monitor, as in `web_gesture.rs`,
//! sees each event before WebKit and tells the UI about the fingers only (`trackpad-scroll`). A glide is never reported,
//! nor is a wheel mouse, whose events have neither phase. The UI decides what a scroll means (`src/lib/swipe.ts`).
//!
//! Once the UI takes a scroll as its swipe (`claim`), the rest of it and its glide are kept from the page, so they cannot
//! scroll the file shown next. The next touch ends that.

use crate::pane_snapshot::CGPoint;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};

/// `NSEventTypeScrollWheel`; its mask is 1 << type.
const SCROLL_WHEEL: usize = 22;

// `NSEventPhase` values.
const BEGAN: usize = 1;
const CHANGED: usize = 1 << 2;
const ENDED: usize = 1 << 3;
const CANCELLED: usize = 1 << 4;
const MAY_BEGIN: usize = 1 << 5;

/// Shift, Control, Option and Command in `NSEventModifierFlags`.
const MODIFIERS: usize = (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20);

/// Whether the UI took the scroll in progress as its own.
static CLAIMED: AtomicBool = AtomicBool::new(false);

pub fn claim() {
    CLAIMED.store(true, Ordering::Relaxed);
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    /// Two fingers rest on the trackpad and have not moved.
    Touch,
    /// They start to move; also the first event when they never rested.
    Begin,
    Move,
    Lift,
    Cancel,
}

/// What the fingers did; None for a glide and for a wheel mouse.
fn kind_of(phase: usize) -> Option<Kind> {
    match phase {
        MAY_BEGIN => Some(Kind::Touch),
        BEGAN => Some(Kind::Begin),
        CHANGED => Some(Kind::Move),
        ENDED => Some(Kind::Lift),
        CANCELLED => Some(Kind::Cancel),
        _ => None,
    }
}

/// Whether an event is kept from the page. The lift goes through, so WebKit knows the scroll ended.
fn withheld(phase: usize, momentum: usize, claimed: bool) -> bool {
    claimed && (phase == CHANGED || momentum != 0)
}

#[derive(Clone, serde::Serialize)]
struct Scroll {
    kind: Kind,
    /// The pointer, in points from the web view's top left (CSS pixels at page zoom 1).
    x: f64,
    y: f64,
    /// How far the content is moved: right and down are positive.
    dx: f64,
    dy: f64,
    /// No modifier key is down.
    plain: bool,
    /// The macOS setting "Swipe between pages" is on for two fingers.
    pages: bool,
}

/// Starts watching the window's trackpad scrolls, for as long as Margin runs.
pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    // SAFETY: on macOS `inner` is the window's WKWebView, alive while this closure runs on the main thread.
    window.with_webview(move |webview| unsafe { monitor(webview.inner().cast(), app) })
}

/// # Safety
/// `webview` is a live WKWebView in its window, and this runs on the main thread.
unsafe fn monitor(webview: *mut AnyObject, app: AppHandle) {
    // SAFETY: the caller's contract. Kept by the handler, so it is alive whenever an event comes.
    let Some(webview) = (unsafe { Retained::retain(webview) }) else { return };
    // Only compared with an event's window, never followed.
    let own: *mut AnyObject = unsafe { msg_send![&*webview, window] };
    let handler = RcBlock::new(move |event: *mut AnyObject| -> *mut AnyObject {
        // SAFETY: AppKit hands the handler a live NSEvent of the scroll type on the main thread; these are NSEvent's and
        // NSView's documented methods with their documented types. Returning nil stops the event.
        unsafe {
            let Some(e) = event.as_ref() else { return event };
            let window: *mut AnyObject = msg_send![e, window];
            if window.is_null() || window != own {
                return event;
            }
            let phase: usize = msg_send![e, phase];
            let momentum: usize = msg_send![e, momentumPhase];
            let kind = kind_of(phase);
            if matches!(kind, Some(Kind::Touch | Kind::Begin)) {
                CLAIMED.store(false, Ordering::Relaxed);
            }
            if let Some(kind) = kind {
                let at: CGPoint = msg_send![e, locationInWindow];
                // A nil view means window coordinates; WKWebView is flipped, so its y runs down from the top.
                let p: CGPoint = msg_send![&*webview, convertPoint: at, fromView: null_mut::<AnyObject>()];
                let dx: f64 = msg_send![e, scrollingDeltaX];
                let dy: f64 = msg_send![e, scrollingDeltaY];
                let modifiers: usize = msg_send![e, modifierFlags];
                let pages: Bool = msg_send![class!(NSEvent), isSwipeTrackingFromScrollEventsEnabled];
                let scroll = Scroll { kind, x: p.x, y: p.y, dx, dy, plain: modifiers & MODIFIERS == 0, pages: pages.as_bool() };
                let _ = app.emit("trackpad-scroll", scroll);
            }
            if withheld(phase, momentum, CLAIMED.load(Ordering::Relaxed)) { null_mut() } else { event }
        }
    });
    let mask: u64 = 1 << SCROLL_WHEEL;
    // SAFETY: addLocalMonitorForEventsMatchingMask:handler: takes an NSEventMask and a block of NSEvent * to NSEvent *,
    // which it copies.
    let monitor: Option<Retained<AnyObject>> =
        unsafe { msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: mask, handler: &*handler] };
    // Never removed, so never released.
    std::mem::forget(monitor);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_fingers_are_reported() {
        assert_eq!(kind_of(MAY_BEGIN), Some(Kind::Touch));
        assert_eq!(kind_of(BEGAN), Some(Kind::Begin));
        assert_eq!(kind_of(CHANGED), Some(Kind::Move));
        assert_eq!(kind_of(ENDED), Some(Kind::Lift));
        assert_eq!(kind_of(CANCELLED), Some(Kind::Cancel));
        // A glide and a wheel mouse have no finger phase.
        assert_eq!(kind_of(0), None);
    }

    #[test]
    fn a_claimed_scroll_and_its_glide_are_kept_from_the_page() {
        assert!(withheld(CHANGED, 0, true));
        assert!(withheld(0, CHANGED, true));
        assert!(!withheld(ENDED, 0, true));
        assert!(!withheld(0, 0, true));
        assert!(!withheld(CHANGED, 0, false));
        assert!(!withheld(0, CHANGED, false));
    }
}
