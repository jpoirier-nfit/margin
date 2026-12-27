/** Reads a right-button drag over a web pane's page, as `web_gesture.rs` reports it, as back or forward. */

import type { Direction } from './webHistory'

/** The shortest drag that counts, in points. */
export const MIN_DRAG = 50

/** Left is back, right is forward; a short drag, or one not clearly sideways, is nothing. */
export function gestureDirection(dx: number, dy: number): Direction | null {
  if (!(Math.abs(dx) >= MIN_DRAG && Math.abs(dx) >= 2 * Math.abs(dy))) return null
  return dx < 0 ? 'back' : 'forward'
}

export interface Point {
  x: number
  y: number
}

/** The most points a trail keeps. */
export const MAX_TRAIL = 400

/**
 * The trail after a `web-pane-trail` event: `at` is where the pointer is in the window, null once the gesture ended.
 * Points are kept relative to `box`, the pane's place in the window.
 */
export function trailStep(trail: Point[], e: { pane: string; at: Point | null }, pane: string, box: { left: number; top: number }): Point[] {
  if (e.pane !== pane) return trail
  if (!e.at) return []
  return [...trail, { x: e.at.x - box.left, y: e.at.y - box.top }].slice(-MAX_TRAIL)
}

/** The direction of a `web-pane-gesture` event for `pane`; null for another pane's, or while the setting is off. */
export function paneGesture(e: { pane: string; dx: number; dy: number }, pane: string, on: boolean): Direction | null {
  return on && e.pane === pane ? gestureDirection(e.dx, e.dy) : null
}
