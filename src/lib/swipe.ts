/** Two-finger swipes over a pane that shows a file: right and left go back and forward through the files viewed in it, a
 *  pull down from the very top closes the file. The backend reports what the fingers do (`trackpad.rs`); a swipe acts
 *  when they lift, and the glide after that is never reported. */
import { listen } from '@tauri-apps/api/event'
import { useEffect, useSyncExternalStore, type RefObject } from 'react'
import { api } from './api'
import { canClosePane, closePane } from './closeTab'
import { getDock } from './dock'
import { flushNotes, unsavedNotes } from './noteSaver'
import { PREVIEW_PANE } from './panes'
import { baseName } from './pins'
import { fileTowards, getApp, navigateFiles, setTabNotice } from './store'

/** Distance after which a scroll is taken as sideways or vertical, for good. */
export const LOCK_PX = 10
/** A swipe at least this long when the fingers lift acts; a shorter one does nothing. */
export const ACT_PX = 100
/** A pull closes only a file that had not scrolled for this long when the fingers touched down. */
export const STILL_MS = 400
/** How far the page follows a pull. */
export const FOLLOW_PX = 48

/** A `trackpad-scroll` event: `Scroll` in `trackpad.rs`. */
export interface Scroll {
  kind: 'touch' | 'begin' | 'move' | 'lift' | 'cancel'
  x: number
  y: number
  /** How far the content is moved: right and down are positive. */
  dx: number
  dy: number
  /** No modifier key is down. */
  plain: boolean
  /** The macOS setting "Swipe between pages" is on for two fingers. */
  pages: boolean
}

/** Where the content under the pointer can still scroll, and whether a pull down there may close the file. */
export interface Room {
  left: boolean
  right: boolean
  closes: boolean
}

type Box = Pick<HTMLElement, 'scrollTop' | 'scrollLeft' | 'scrollWidth' | 'clientWidth' | 'parentElement' | 'closest' | 'tagName'>
export type Body = Box & Pick<HTMLElement, 'addEventListener' | 'removeEventListener' | 'style'>

/** The room of every scroller from `target` up to the pane's `body`. A picture or video takes a vertical scroll as zoom,
 *  so it never closes; one zoomed past the pane is not swiped away either. */
export function roomAround(target: Box, body: Box): Room {
  const room: Room = { left: false, right: false, closes: !target.closest('.media.zoomable') }
  if (target.closest('.media.pannable')) room.left = room.right = true
  for (let el: Box | null = target; el; el = el === body ? null : el.parentElement) {
    if (el.scrollTop > 0) room.closes = false
    if (el.scrollWidth - el.clientWidth <= 1 || !/auto|scroll/.test(getComputedStyle(el as Element).overflowX)) continue
    if (el.scrollLeft > 1) room.left = true
    if (el.scrollLeft + el.clientWidth < el.scrollWidth - 1) room.right = true
  }
  return room
}

/** A pane that shows a file. */
interface Shown {
  body: Body
  pane: string
  path: string
  /** When it last scrolled or changed file. */
  moved: number
}

const shown = new Map<Box, Shown>()

/** Lets swipes act on `pane` while its `body` shows `path`; returns the removal. */
export function registerPane(body: Body, pane: string, path: string): () => void {
  const entry: Shown = { body, pane, path, moved: performance.now() }
  const onScroll = () => void (entry.moved = performance.now())
  shown.set(body, entry)
  // Scroll events do not bubble; on the way down the boxes inside count too.
  body.addEventListener('scroll', onScroll, true)
  return () => {
    body.removeEventListener('scroll', onScroll, true)
    if (shown.get(body) === entry) shown.delete(body)
  }
}

/** The pane `target` lies in. Null over a PDF, whose frame does not tell where it is scrolled. */
function paneAt(target: Box | null): Shown | null {
  if (target?.tagName === 'IFRAME') return null
  for (let el = target; el; el = el.parentElement) {
    const entry = shown.get(el)
    if (entry) return entry
  }
  return null
}

/** What the pane shows about the swipe in progress. */
export interface Hint {
  pane: string
  at: 'left' | 'right' | 'top'
  text: string
  /** Letting go now acts. */
  solid: boolean
}

let hint: Hint | null = null
const listeners = new Set<() => void>()
function show(next: Hint | null) {
  if (next?.pane === hint?.pane && next?.text === hint?.text && next?.solid === hint?.solid) return
  hint = next
  listeners.forEach((l) => l())
}
export const getHint = () => hint

/** The hint `pane` shows, if any. */
export function useSwipeHint(pane: string): Hint | null {
  const get = () => (hint?.pane === pane ? hint : null)
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    get,
    get,
  )
}

/** Saves the shown file's edits before a swipe leaves it. False when they cannot be saved (it then stays, with a notice)
 *  or when another file is shown by the time they are. */
async function savedShown(): Promise<boolean> {
  const path = getApp().selected
  if (path && unsavedNotes().includes(path) && (await flushNotes([path])).length) {
    setTabNotice(`"${baseName(path)}" could not be saved, so the swipe left it open.`)
    return false
  }
  return path !== null && getApp().selected === path
}

/** What swipes do. The preview's list of viewed files is the one the toolbar's arrows use. A split pane shows one file
 *  for as long as it is open, so its own list has nowhere to go. */
export const swipeActions = {
  target: async (pane: string, dir: -1 | 1): Promise<string | null> => (pane === PREVIEW_PANE ? fileTowards(dir) : null),
  async go(pane: string, dir: -1 | 1) {
    if (pane === PREVIEW_PANE && (await savedShown())) await navigateFiles(dir)
  },
  canClose: (pane: string) => canClosePane(pane),
  close(pane: string) {
    const panel = getDock()?.getPanel(pane)
    if (panel || pane === PREVIEW_PANE) closePane(panel)
  },
  claim: () => void api.claimSwipe().catch(() => undefined),
}

interface Swipe {
  on: Shown
  room: Room
  still: boolean
  /** Fingers resting, moving but undecided, sideways, a pull down, or not a swipe. */
  as: 'touched' | 'undecided' | 'sideways' | 'pull' | 'none'
  x: number
  y: number
  dir: -1 | 1
  /** The file a sideways swipe leads to: looked up once, null when there is none. */
  target: Promise<string | null>
  name: string | null
}

/** Reads swipes from the fingers' events. Where the content can scroll is taken once, when they touch down: a scroll that
 *  reaches an edge only scrolls, and the next one from there is a swipe. */
export function swipeInput(elementAt: (x: number, y: number) => Box | null, act: typeof swipeActions = swipeActions) {
  let g: Swipe | null = null

  const start = (e: Scroll): Swipe | null => {
    const target = elementAt(e.x, e.y)
    const on = paneAt(target)
    if (!target || !on) return null
    return {
      on, room: roomAround(target, on.body), still: performance.now() - on.moved >= STILL_MS,
      as: 'touched', x: 0, y: 0, dir: 1, target: Promise.resolve(null), name: null,
    }
  }

  const decide = (s: Swipe, pages: boolean) => {
    s.as = 'none'
    if (Math.abs(s.x) >= 2 * Math.abs(s.y)) {
      s.dir = s.x > 0 ? -1 : 1
      if (!pages || (s.dir < 0 ? s.room.left : s.room.right)) return
      s.as = 'sideways'
      s.target = act.target(s.on.pane, s.dir)
      void s.target.then((path) => {
        if (!path || g !== s || s.as !== 'sideways') return
        s.name = baseName(path)
        act.claim()
        draw(s)
      })
    } else if (s.y > 0 && s.room.closes && s.still && act.canClose(s.on.pane)) {
      s.as = 'pull'
      act.claim()
    }
  }

  /** How far the swipe went the way it was decided. */
  const reach = (s: Swipe) => (s.as === 'pull' ? s.y : s.as === 'sideways' ? -s.x * s.dir : 0)

  const draw = (s: Swipe) => {
    const far = reach(s)
    const solid = far >= ACT_PX
    if (s.as === 'pull') {
      s.on.body.style.transform = far > 0 ? `translateY(${Math.min(FOLLOW_PX, (far * FOLLOW_PX) / ACT_PX)}px)` : ''
      show(far > 0 ? { pane: s.on.pane, at: 'top', text: solid ? 'Let go to close' : 'Pull to close', solid } : null)
    } else if (s.as === 'sideways' && s.name !== null) {
      const text = `${s.dir < 0 ? 'Back' : 'Forward'}: ${s.name}`
      show(far > 0 ? { pane: s.on.pane, at: s.dir < 0 ? 'left' : 'right', text, solid } : null)
    }
  }

  const clear = (s: Swipe) => {
    if (s.as === 'pull') s.on.body.style.transform = ''
    show(null)
  }
  const end = () => {
    if (g) clear(g)
    g = null
  }

  const release = async (s: Swipe) => {
    if (reach(s) < ACT_PX) return
    if (s.as === 'sideways' && !(await s.target)) return
    // The pane may have moved on to another file under the fingers.
    if (shown.get(s.on.body) !== s.on) return
    if (s.as === 'pull') act.close(s.on.pane)
    else await act.go(s.on.pane, s.dir)
  }

  return (e: Scroll) => {
    if (e.kind === 'touch' || (e.kind === 'begin' && g?.as !== 'touched')) {
      end()
      g = start(e)
    }
    if (!g || e.kind === 'touch') return
    if (e.kind === 'cancel') return end()
    if (g.as === 'touched') g.as = 'undecided'
    if (!e.plain) {
      clear(g)
      g.as = 'none'
    }
    g.x += e.dx
    g.y += e.dy
    if (g.as === 'undecided' && Math.hypot(g.x, g.y) >= LOCK_PX) decide(g, e.pages)
    if (e.kind === 'lift') {
      const done = g
      end()
      void release(done)
    } else draw(g)
  }
}

/** Starts reading the trackpad for the whole window; returns the stop. */
export function startSwipes(): () => void {
  const read = swipeInput((x, y) => document.elementFromPoint(x, y) as HTMLElement | null)
  const off = listen<Scroll>('trackpad-scroll', (e) => read(e.payload))
  return () => void off.then((f) => f(), () => undefined)
}

/** Lets swipes act on `pane` while `ref` shows `path`; null when it shows no file. */
export function useSwipes(ref: RefObject<HTMLElement | null>, pane: string, path: string | null) {
  useEffect(() => {
    if (ref.current && path !== null) return registerPane(ref.current, pane, path)
  }, [ref, pane, path])
}
