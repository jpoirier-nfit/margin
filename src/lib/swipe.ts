/** Two-finger swipes over a pane that shows a file: sideways goes back and forward through the files viewed there, a pull
 *  down from the very top closes the file. The page sees only wheel events, not fingers, so `swipe.rs` reports each touch;
 *  a wheel mouse and the glide after the fingers lift are never part of one. A swipe acts when the fingers lift. */
import { listen } from '@tauri-apps/api/event'
import { useEffect, useState, type RefObject } from 'react'
import { api } from './api'

/** Distance after which a touch is taken as sideways or vertical, for good. */
export const LOCK_PX = 10
/** A swipe at least this long when the fingers lift acts. */
export const ACT_PX = 100
/** How far the page follows a pull. */
export const FOLLOW_PX = 48
/** A pull closes only when nothing in the pane scrolled for this long before the fingers came down. */
export const STILL_MS = 400
/** The glide of a swipe ends with a pause this long; a wheel event after it is a new scroll. */
const GAP_MS = 200

/** A `swipe-touch` event, from `swipe.rs`. Right and down are positive, as the content moves. */
export interface Touch {
  touch: number
  step: 'down' | 'move' | 'up' | 'cancel'
  dx: number
  dy: number
  /** The pointer, in the window. */
  x: number
  y: number
  /** A modifier key is held. */
  keys: boolean
  /** macOS's "Swipe between pages" is on for two fingers. */
  pages: boolean
}

/** What a pane does with a swipe. */
export interface SwipePane {
  /** The file shown now. */
  file: () => string | null
  /** The nearest file back (-1) or forward that still exists, and how to show it. */
  find: (dir: -1 | 1) => Promise<{ path: string; go: () => unknown } | null>
  closes: () => boolean
  close: () => unknown
}

/** What a pane draws while the fingers are down; `ready` is when letting go acts. */
export type SwipeView =
  | { kind: 'back' | 'forward'; name: string; ready: boolean }
  | { kind: 'close'; pull: number; ready: boolean }

/** Where the content under the pointer can still scroll, and whether a pull down there may close the file. */
export interface Room {
  left: boolean
  right: boolean
  closes: boolean
}

type Box = Pick<HTMLElement, 'scrollTop' | 'scrollLeft' | 'scrollWidth' | 'clientWidth' | 'parentElement' | 'closest'>

/** The room of every scroller from `target` up to the pane's `body`. A picture or video takes a vertical scroll as
 *  zoom, so it never closes; one zoomed past the pane is not swiped away either. */
export function roomAround(target: Box | null, body: Box): Room {
  const room: Room = { left: false, right: false, closes: !target?.closest('.media.zoomable') }
  if (target?.closest('.media.pannable')) room.left = room.right = true
  for (let el = target; el; el = el === body ? null : el.parentElement) {
    if (el.scrollTop > 0) room.closes = false
    if (el.scrollWidth - el.clientWidth <= 1 || !/auto|scroll/.test(getComputedStyle(el as Element).overflowX)) continue
    if (el.scrollLeft > 1) room.left = true
    if (el.scrollLeft + el.clientWidth < el.scrollWidth - 1) room.right = true
  }
  return room
}

type Body = Box & Pick<HTMLElement, 'contains' | 'addEventListener' | 'removeEventListener'>

interface Shown {
  body: Body
  pane: SwipePane
  show: (view: SwipeView | null) => void
  /** When something in the pane last scrolled. */
  scrolled: number
}

interface Gesture extends Room {
  touch: number
  at: Shown
  file: string | null
  pages: boolean
  still: boolean
  as: 'undecided' | 'sideways' | 'pull'
  dir: -1 | 1
  x: number
  y: number
  target: ReturnType<SwipePane['find']>
  name: string | null
}

const panes = new Set<Shown>()
let g: Gesture | null = null
/** The wheel events of a swipe, and of its glide, scroll and zoom nothing. */
let taking = false
let lastWheel = 0

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
/** How far the fingers went the way the swipe goes: back is to the right. */
const travel = (s: Gesture) => (s.as === 'pull' ? s.y : -s.dir * s.x)

function draw(s: Gesture) {
  const far = travel(s)
  const ready = far >= ACT_PX
  if (far <= 0) s.at.show(null)
  else if (s.as === 'pull') s.at.show({ kind: 'close', pull: Math.min(far, FOLLOW_PX), ready })
  else s.at.show(s.name === null ? null : { kind: s.dir < 0 ? 'back' : 'forward', name: s.name, ready })
}

function end() {
  g?.at.show(null)
  g = null
}

/** A plain scroll: nothing more of this touch is wanted. */
function drop(touch: number) {
  end()
  void api.swipeDrop(touch).catch(() => undefined)
}

function begin(t: Touch) {
  end()
  taking = false
  const target = document.elementFromPoint(t.x, t.y) as HTMLElement | null
  const at = target && [...panes].find((p) => p.body.contains(target))
  // Where a PDF is scrolled to cannot be read from outside its frame.
  if (!at || target.tagName === 'IFRAME') return drop(t.touch)
  g = {
    ...roomAround(target, at.body), touch: t.touch, at, file: at.pane.file(), pages: t.pages,
    still: performance.now() - at.scrolled >= STILL_MS, as: 'undecided', dir: 1, x: 0, y: 0, target: Promise.resolve(null), name: null,
  }
}

/** Chooses the direction, once; false when the touch is a plain scroll. */
function choose(s: Gesture): boolean {
  if (Math.abs(s.x) < 2 * Math.abs(s.y)) {
    s.as = 'pull'
    return s.y > 0 && s.closes && s.still && s.at.pane.closes()
  }
  s.as = 'sideways'
  s.dir = s.x > 0 ? -1 : 1
  if (!s.pages || (s.dir < 0 ? s.left : s.right)) return false
  s.target = s.at.pane.find(s.dir).catch(() => null)
  void s.target.then((to) => {
    s.name = to && baseName(to.path)
    if (g === s) draw(s)
  })
  return true
}

function move(s: Gesture, t: Touch): boolean {
  s.x += t.dx
  s.y += t.dy
  if (s.as === 'undecided') {
    if (!t.keys && Math.hypot(s.x, s.y) < LOCK_PX) return true
    if (t.keys || !choose(s)) return drop(t.touch), false
    taking = true
  }
  draw(s)
  return true
}

function release(s: Gesture) {
  end()
  lastWheel = performance.now()
  if (s.as === 'undecided' || travel(s) < ACT_PX) return
  // The AI may have put another file here since the fingers came down: that one is not swiped away.
  const same = () => s.at.pane.file() === s.file
  if (s.as === 'pull') {
    if (same()) void s.at.pane.close()
  } else void s.target.then((to) => to && same() && to.go())
}

export function onTouch(t: Touch) {
  if (t.step === 'down') begin(t)
  if (!g || g.touch !== t.touch) return
  if (t.step === 'cancel') return end()
  if (move(g, t) && t.step === 'up') release(g)
}

function onWheel(e: Pick<WheelEvent, 'timeStamp' | 'preventDefault' | 'stopPropagation'>) {
  if (!taking) return
  if (!g && e.timeStamp - lastWheel >= GAP_MS) {
    taking = false
    return
  }
  lastWheel = e.timeStamp
  e.preventDefault()
  e.stopPropagation()
}

let listening = false
function listenOnce() {
  if (listening) return
  listening = true
  // Outside Tauri (a browser, the screenshot harness) there are no touches to hear of.
  listen<Touch>('swipe-touch', (e) => onTouch(e.payload)).catch(() => (listening = false))
}

/** Reads swipes over `body`; `show` gets what to draw. Listens on the way down, before a picture's own wheel zoom; not
 *  passive, so a swipe can stop the scroll. */
export function attachSwipes(body: Body, pane: SwipePane, show: Shown['show']) {
  listenOnce()
  const shown: Shown = { body, pane, show, scrolled: -Infinity }
  const onScroll = () => void (shown.scrolled = performance.now())
  panes.add(shown)
  body.addEventListener('wheel', onWheel, { capture: true, passive: false })
  body.addEventListener('scroll', onScroll, { capture: true })
  return () => {
    if (g?.at === shown) end()
    panes.delete(shown)
    body.removeEventListener('wheel', onWheel, { capture: true })
    body.removeEventListener('scroll', onScroll, { capture: true })
  }
}

/** Installs the swipes on a pane's body while it shows a file (`pane` is not null); returns what to draw. */
export function useSwipes(ref: RefObject<HTMLElement | null>, pane: SwipePane | null): SwipeView | null {
  const [view, setView] = useState<SwipeView | null>(null)
  useEffect(() => {
    if (ref.current && pane) return attachSwipes(ref.current, pane, setView)
  }, [ref, pane])
  return view
}
