//! Right-button drags over a web pane's page, for back and forward.
//!
//! Mouse events over a frame go to its page, never to Margin's UI. So a local AppKit event monitor
//! (`NSEvent addLocalMonitorForEventsMatchingMask:handler:`) sees Margin's own right-button events before WebKit does. It
//! needs no permission (only a global monitor does), puts no script in the page, and a page cannot make an `NSEvent`.
//! The UI arms it with the pane's id while the pointer is over that pane's frame; otherwise every event passes through.
//!
//! While armed, a press is held back. Released near where it went down, it is a click: the press is sent on, then the
//! release, and the page or WebKit shows its menu. Otherwise the page gets neither, and the UI gets how far the pointer
//! went (`web-pane-gesture`) and decides what that means (`src/lib/webGesture.ts`). Once the drag is longer than a click,
//! the UI also gets each place the pointer passes (`web-pane-trail`), then null when the button is released.

use std::sync::Mutex;

/// The pane whose frame the pointer is over, while gestures are on.
static ARMED: Mutex<Option<String>> = Mutex::new(None);

pub fn arm(pane: Option<String>) {
    if let Ok(mut armed) = ARMED.lock() {
        *armed = pane;
    }
}

/// How far, in points, the pointer may move between press and release of a click.
const CLICK_SLOP: f64 = 8.0;

fn is_click(dx: f64, dy: f64) -> bool {
    dx.hypot(dy) <= CLICK_SLOP
}

#[cfg(target_os = "macos")]
pub use mac::install;

#[cfg(target_os = "macos")]
mod mac {
    use super::{ARMED, is_click};
    use crate::pane_snapshot::CGPoint;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::cell::{Cell, RefCell};
    use std::ptr::null_mut;
    use tauri::{AppHandle, Emitter, Manager};

    // `NSEventType` values; a type's mask is 1 << type.
    const RIGHT_DOWN: usize = 3;
    const RIGHT_UP: usize = 4;
    const RIGHT_DRAGGED: usize = 7;

    #[derive(Clone, serde::Serialize)]
    struct Drag {
        pane: String,
        dx: f64,
        /// Down is positive, as in the page.
        dy: f64,
    }

    /// A place in the web view, in points from its top left (CSS pixels at page zoom 1).
    #[derive(Clone, serde::Serialize)]
    struct Place {
        x: f64,
        y: f64,
    }

    /// Where the pointer is during a gesture; no place once it ended.
    #[derive(Clone, serde::Serialize)]
    struct Trail {
        pane: String,
        at: Option<Place>,
    }

    /// A press not sent on yet.
    struct Held {
        press: Retained<AnyObject>,
        pane: String,
        at: CGPoint,
        /// Whether the UI is drawing this drag's trail.
        trailing: bool,
    }

    fn end_trail(app: &AppHandle, held: &Held) {
        if held.trailing {
            let _ = app.emit("web-pane-trail", Trail { pane: held.pane.clone(), at: None });
        }
    }

    /// A window location as a place in `webview`.
    ///
    /// # Safety
    /// `webview` is a live WKWebView and this runs on the main thread.
    unsafe fn place_in(webview: &AnyObject, at: CGPoint) -> Place {
        // SAFETY: the caller's contract; NSView's documented method, where a nil view means window coordinates.
        // WKWebView is a flipped view, so its y runs down from the top.
        let p: CGPoint = unsafe { msg_send![webview, convertPoint: at, fromView: null_mut::<AnyObject>()] };
        Place { x: p.x, y: p.y }
    }

    /// Starts watching the window's right-button events, for as long as Margin runs.
    pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
        let app = window.app_handle().clone();
        // SAFETY: on macOS `inner` is the window's WKWebView, alive while this closure runs on the main thread.
        window.with_webview(move |webview| unsafe { monitor(webview.inner().cast(), app) })
    }

    /// # Safety
    /// `webview` is a live WKWebView in its window, and this runs on the main thread.
    unsafe fn monitor(webview: *mut AnyObject, app: AppHandle) {
        // SAFETY: the caller's contract.
        // Kept by the handler, so it is alive whenever an event comes.
        let Some(webview) = (unsafe { Retained::retain(webview) }) else { return };
        // Only compared with an event's window, never followed.
        let own: *mut AnyObject = unsafe { msg_send![&*webview, window] };
        let held: RefCell<Option<Held>> = RefCell::new(None);
        let resending = Cell::new(false);
        let handler = RcBlock::new(move |event: *mut AnyObject| -> *mut AnyObject {
            // SAFETY: AppKit hands the handler a live NSEvent on the main thread; these are NSEvent's and NSWindow's
            // documented methods with their documented types. Returning nil stops the event.
            unsafe {
                let Some(e) = event.as_ref() else { return event };
                if resending.get() {
                    return event;
                }
                let kind: usize = msg_send![e, type];
                match kind {
                    RIGHT_DOWN => {
                        // A drag whose release never came ends here.
                        if let Some(old) = held.replace(None) {
                            end_trail(&app, &old);
                        }
                        let window: *mut AnyObject = msg_send![e, window];
                        let pane = ARMED.lock().ok().and_then(|armed| armed.clone());
                        let (Some(pane), Some(press)) = (pane, Retained::retain(event)) else { return event };
                        if window.is_null() || window != own {
                            return event;
                        }
                        let at: CGPoint = msg_send![e, locationInWindow];
                        held.replace(Some(Held { press, pane, at, trailing: false }));
                        null_mut()
                    }
                    RIGHT_DRAGGED => {
                        // Taken out while the UI is told, then put back.
                        let Some(mut h) = held.replace(None) else { return event };
                        let to: CGPoint = msg_send![e, locationInWindow];
                        let send = |at: CGPoint| {
                            let _ = app.emit("web-pane-trail", Trail { pane: h.pane.clone(), at: Some(place_in(&webview, at)) });
                        };
                        let started = !h.trailing && !is_click(to.x - h.at.x, h.at.y - to.y);
                        if started {
                            send(h.at);
                        }
                        if started || h.trailing {
                            send(to);
                        }
                        h.trailing |= started;
                        held.replace(Some(h));
                        null_mut()
                    }
                    RIGHT_UP => {
                        // Taken out before anything is sent, which may come back here.
                        let Some(h) = held.replace(None) else { return event };
                        end_trail(&app, &h);
                        let to: CGPoint = msg_send![e, locationInWindow];
                        let (dx, dy) = (to.x - h.at.x, h.at.y - to.y);
                        if !is_click(dx, dy) {
                            let _ = app.emit("web-pane-gesture", Drag { pane: h.pane, dx, dy });
                            return null_mut();
                        }
                        let window: *mut AnyObject = msg_send![&*h.press, window];
                        if let Some(window) = window.as_ref() {
                            resending.set(true);
                            let _: () = msg_send![window, sendEvent: &*h.press];
                            resending.set(false);
                        }
                        event
                    }
                    _ => event,
                }
            }
        });
        let mask: u64 = (1 << RIGHT_DOWN) | (1 << RIGHT_UP) | (1 << RIGHT_DRAGGED);
        // SAFETY: addLocalMonitorForEventsMatchingMask:handler: takes an NSEventMask and a block of NSEvent * to
        // NSEvent *, which it copies.
        let monitor: Option<Retained<AnyObject>> =
            unsafe { msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: mask, handler: &*handler] };
        // Never removed, so never released.
        std::mem::forget(monitor);
    }
}

#[cfg(test)]
mod tests {
    use super::is_click;

    #[test]
    fn a_release_near_the_press_is_a_click() {
        assert!(is_click(0.0, 0.0));
        assert!(is_click(-5.0, 6.0));
        assert!(!is_click(-9.0, 0.0));
        assert!(!is_click(0.0, 60.0));
    }
}
