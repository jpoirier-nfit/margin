//! Two-finger touches on the trackpad, for the swipes over a pane that shows a file.
//!
//! A page sees only wheel events: not when the fingers come down or lift, nor which events are the glide after. So a local
//! AppKit event monitor (as in `web_gesture.rs`) reads the phases of Margin's own scroll events and passes every event on
//! unchanged. The UI gets each touch as `swipe-touch` events and decides what it means (`src/lib/swipe.ts`); once it knows
//! that a touch is a plain scroll it says so (`drop_touch`) and hears no more of that one.

use std::sync::atomic::{AtomicU64, Ordering};

/// The last touch the UI wants no more of. Touches count from 1.
static DROPPED: AtomicU64 = AtomicU64::new(0);

pub fn drop_touch(touch: u64) {
    DROPPED.store(touch, Ordering::Relaxed);
}

#[cfg(target_os = "macos")]
pub use mac::install;

#[cfg(target_os = "macos")]
mod mac {
    use super::{DROPPED, Ordering};
    use crate::pane_snapshot::CGPoint;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::cell::Cell;
    use std::ptr::null_mut;
    use tauri::{AppHandle, Emitter, Manager};

    /// `NSEventTypeScrollWheel`; its mask is 1 << type.
    const SCROLL_WHEEL: usize = 22;

    // `NSEventPhase` values.
    const BEGAN: usize = 1;
    const CHANGED: usize = 4;
    const ENDED: usize = 8;
    const CANCELLED: usize = 16;
    const MAY_BEGIN: usize = 32;

    /// `NSEventModifierFlags` for Shift, Control, Option and Command.
    const KEYS: usize = (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20);

    #[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
    #[serde(rename_all = "lowercase")]
    enum Step {
        Down,
        Move,
        Up,
        Cancel,
    }

    /// `Touch` in `src/lib/swipe.ts`.
    #[derive(Clone, serde::Serialize)]
    struct Touch {
        touch: u64,
        step: Step,
        /// How far the content is asked to move: right and down are positive.
        dx: f64,
        dy: f64,
        /// The pointer, in points from the web view's top left (CSS pixels at page zoom 1).
        x: f64,
        y: f64,
        /// A modifier key is held.
        keys: bool,
        /// macOS's "Swipe between pages" is on for two fingers.
        pages: bool,
    }

    /// What a scroll event is to a touch. A wheel mouse's events have no phase, and the glide's have only a momentum phase:
    /// neither is one.
    fn step_of(phase: usize, momentum: usize, touching: bool) -> Option<Step> {
        if momentum != 0 {
            return None;
        }
        match phase {
            MAY_BEGIN => Some(Step::Down),
            BEGAN if !touching => Some(Step::Down),
            BEGAN | CHANGED if touching => Some(Step::Move),
            ENDED if touching => Some(Step::Up),
            CANCELLED if touching => Some(Step::Cancel),
            _ => None,
        }
    }

    /// Starts watching the window's scroll events, for as long as Margin runs.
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
        let touch = Cell::new(0_u64);
        let touching = Cell::new(false);
        let handler = RcBlock::new(move |event: *mut AnyObject| -> *mut AnyObject {
            // SAFETY: AppKit hands the handler a live NSEvent on the main thread; these are NSEvent's and NSView's
            // documented methods with their documented types, and the mask lets only scroll events through.
            unsafe {
                let Some(e) = event.as_ref() else { return event };
                let phase: usize = msg_send![e, phase];
                let momentum: usize = msg_send![e, momentumPhase];
                let Some(step) = step_of(phase, momentum, touching.get()) else { return event };
                if step == Step::Down {
                    let window: *mut AnyObject = msg_send![e, window];
                    touching.set(!window.is_null() && window == own);
                    if !touching.get() {
                        return event;
                    }
                    touch.set(touch.get() + 1);
                } else if step != Step::Move {
                    touching.set(false);
                }
                if DROPPED.load(Ordering::Relaxed) == touch.get() {
                    return event;
                }
                let dx: f64 = msg_send![e, scrollingDeltaX];
                let dy: f64 = msg_send![e, scrollingDeltaY];
                let flags: usize = msg_send![e, modifierFlags];
                let at: CGPoint = msg_send![e, locationInWindow];
                // A nil view means window coordinates. WKWebView is a flipped view, so its y runs down from the top.
                let at: CGPoint = msg_send![&*webview, convertPoint: at, fromView: null_mut::<AnyObject>()];
                let pages: bool = msg_send![class!(NSEvent), isSwipeTrackingFromScrollEventsEnabled];
                let payload = Touch { touch: touch.get(), step, dx, dy, x: at.x, y: at.y, keys: flags & KEYS != 0, pages };
                let _ = app.emit("swipe-touch", payload);
            }
            event
        });
        let mask: u64 = 1 << SCROLL_WHEEL;
        // SAFETY: addLocalMonitorForEventsMatchingMask:handler: takes an NSEventMask and a block of NSEvent * to
        // NSEvent *, which it copies.
        let monitor: Option<Retained<AnyObject>> =
            unsafe { msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: mask, handler: &*handler] };
        // Never removed, so never released.
        std::mem::forget(monitor);
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_touch_runs_from_the_fingers_coming_down_to_their_release() {
            assert_eq!(step_of(MAY_BEGIN, 0, false), Some(Step::Down));
            assert_eq!(step_of(BEGAN, 0, true), Some(Step::Move), "the same fingers, now moving");
            assert_eq!(step_of(BEGAN, 0, false), Some(Step::Down));
            assert_eq!(step_of(CHANGED, 0, true), Some(Step::Move));
            assert_eq!(step_of(ENDED, 0, true), Some(Step::Up));
            assert_eq!(step_of(CANCELLED, 0, true), Some(Step::Cancel));
        }

        #[test]
        fn a_wheel_mouse_and_the_glide_are_no_touch() {
            assert_eq!(step_of(0, 0, false), None);
            assert_eq!(step_of(0, 0, true), None);
            for momentum in [BEGAN, CHANGED, ENDED] {
                assert_eq!(step_of(0, momentum, false), None);
                assert_eq!(step_of(0, momentum, true), None);
            }
            assert_eq!(step_of(CHANGED, 0, false), None, "a touch that began in another window");
        }
    }
}
