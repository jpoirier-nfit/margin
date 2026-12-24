/** Reads a right-button drag over a web pane's page, as `web_gesture.rs` reports it, as back or forward. */

import type { Direction } from './webHistory'

/** The shortest drag that counts, in points. */
export const MIN_DRAG = 50

/** Left is back, right is forward; a short drag, or one not clearly sideways, is nothing. */
export function gestureDirection(dx: number, dy: number): Direction | null {
  if (!(Math.abs(dx) >= MIN_DRAG && Math.abs(dx) >= 2 * Math.abs(dy))) return null
  return dx < 0 ? 'back' : 'forward'
}

/** The direction of a `web-pane-gesture` event for `pane`; null for another pane's, or while the setting is off. */
export function paneGesture(e: { pane: string; dx: number; dy: number }, pane: string, on: boolean): Direction | null {
  return on && e.pane === pane ? gestureDirection(e.dx, e.dy) : null
}
