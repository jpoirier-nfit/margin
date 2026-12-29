/** Two-finger swipes over the preview: sideways goes back and forward through the files viewed, a firm pull down from the
 *  very top closes the file. A page sees only wheel events, not fingers, so a gesture is a run of them without a pause. */
import { useEffect, type RefObject } from 'react'
import { flushNotes, unsavedNotes } from './noteSaver'
import { closeFileTab, getApp, navigateFiles, setTabNotice } from './store'

/** A pause this long ends a gesture; the inertia after the fingers lift has no such pause, so it is part of it. */
export const GAP_MS = 200
/** A pull may close only after this long without scrolling, so repeated flicks up to the top never do. */
export const REST_MS = 600
/** Distance after which a gesture is taken as sideways or vertical, for good. */
const LOCK_PX = 10
export const NAV_PX = 150
export const CLOSE_PX = 320
/** A mouse wheel makes few, large events where a trackpad makes many: fewer than this is no pull. */
export const CLOSE_EVENTS = 8
const EVENT_CAP_PX = 120

/** Where the content under the pointer can still scroll, and whether a pull down there may close the file. */
export interface Room {
  left: boolean
  right: boolean
  closes: boolean
}

type Box = Pick<HTMLElement, 'scrollTop' | 'scrollLeft' | 'scrollWidth' | 'clientWidth' | 'parentElement' | 'closest'>

/** The room of every scroller from `target` up to the preview's `body`. A picture or video takes a vertical scroll as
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

export interface SwipeActions {
  go: (dir: -1 | 1) => unknown
  close: () => unknown
}

interface Gesture extends Room {
  /** Undecided, sideways, a pull down, not ours, or done: what is left of it must not move the next file. */
  as: 'undecided' | 'sideways' | 'pull' | 'none' | 'done'
  rested: boolean
  dir: -1 | 1
  x: number
  y: number
  pull: number
  peak: number
  events: number
}

type Wheel = Pick<WheelEvent,
  'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'timeStamp' | 'target' | 'preventDefault' | 'stopPropagation'>

/** Reads swipes from wheel events. The room is taken once, where the gesture starts: one that scrolls wide content to its
 *  edge, or text up to its top, only scrolls, and the next one from there is a swipe. */
export function swipeInput(roomAt: (target: EventTarget | null) => Room, act: SwipeActions) {
  let last = -Infinity
  let g: Gesture | null = null
  const take = (e: Wheel) => {
    e.preventDefault()
    e.stopPropagation()
  }
  return (e: Wheel) => {
    const quiet = e.timeStamp - last
    last = e.timeStamp
    if (!g || quiet >= GAP_MS)
      g = { ...roomAt(e.target), as: 'undecided', rested: quiet >= REST_MS, dir: 1, x: 0, y: 0, pull: 0, peak: 0, events: 0 }
    if (e.deltaMode !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
      g.as = 'none'
      return
    }
    g.x += e.deltaX
    g.y += e.deltaY
    g.events++
    if (g.as === 'undecided' && Math.hypot(g.x, g.y) >= LOCK_PX) {
      g.dir = g.x < 0 ? -1 : 1
      if (Math.abs(g.x) >= 2 * Math.abs(g.y)) g.as = (g.dir < 0 ? g.left : g.right) ? 'none' : 'sideways'
      else g.as = -g.y >= 2 * Math.abs(g.x) && g.closes && g.rested ? 'pull' : 'none'
    }
    if (g.as === 'sideways') {
      take(e)
      if (g.x * g.dir < NAV_PX) return
      g.as = 'done'
      act.go(g.dir)
    } else if (g.as === 'pull') {
      if (e.deltaY > 0) {
        g.as = 'none'
        return
      }
      // Inertia only slows down, so what is under half the fastest event is not the fingers pulling.
      const d = Math.min(-e.deltaY, EVENT_CAP_PX)
      g.peak = Math.max(g.peak, d)
      if (d >= g.peak / 2) g.pull += d
      if (g.pull < CLOSE_PX || g.events < CLOSE_EVENTS) return
      g.as = 'done'
      take(e)
      act.close()
    } else if (g.as === 'done') {
      if (e.deltaY > Math.abs(e.deltaX)) g.as = 'none'
      else take(e)
    }
  }
}

/** Saves the shown file's edits before a swipe leaves it. Null when they cannot be saved (it then stays, with a notice)
 *  or when another file is shown by the time they are. */
async function savedShown(): Promise<string | null> {
  const path = getApp().selected
  if (path && unsavedNotes().includes(path) && (await flushNotes([path])).length) {
    setTabNotice(`"${path.slice(path.lastIndexOf('/') + 1)}" could not be saved, so the swipe left it open.`)
    return null
  }
  return getApp().selected === path ? path : null
}

export const swipeActions = {
  async go(dir: -1 | 1) {
    if (await savedShown()) await navigateFiles(dir)
  },
  async close() {
    const path = await savedShown()
    if (path) await closeFileTab(path)
  },
}

type Body = Box & Pick<EventTarget, 'addEventListener' | 'removeEventListener'>

/** Listens on the way down, before a picture's own wheel zoom; not passive, so a swipe can stop the scroll. */
export function attachSwipes(body: Body, act: SwipeActions = swipeActions) {
  const onWheel = swipeInput((t) => roomAround(t as Box | null, body), act) as unknown as EventListener
  const options = { capture: true, passive: false }
  body.addEventListener('wheel', onWheel, options)
  return () => body.removeEventListener('wheel', onWheel, options)
}

/** Installs the swipes on the preview's body while a file is shown. */
export function useSwipes(ref: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    if (ref.current && on) return attachSwipes(ref.current)
  }, [ref, on])
}
