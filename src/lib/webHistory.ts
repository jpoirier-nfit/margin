/**
 * Back and forward for web panes. Every frame in Margin's window shares one session history, and a page's address and
 * history cannot be read from outside its frame. So Margin notes which pane made each entry, from the frame's load
 * events and `history.length`, and lets a pane step only over an entry of its own: one pane's Back never moves another.
 *
 * A page can also move without a load and without changing the length: a view that changes only the `#` part, opened
 * after Back, replaces the forward entry. So once the pointer has been over the page, Margin keeps every position the
 * window may be at (`index` to `top`) and offers a step when any of them allows it. A step too many at an end does
 * nothing; a missing one is a button that looks broken.
 */

import { useSyncExternalStore } from 'react'

export type Direction = 'back' | 'forward'

export interface WebHistory {
  /** `history.length` when last read. */
  len: number
  /** Where the window is in the session history; the earliest place it may be when that is not certain. */
  index: number
  /** The latest place it may be; `index` when that is certain. */
  top: number
  /** `owners[i]` is the pane whose navigation made entry `i`; null for Margin's own, a removed frame's or an unknown one. */
  owners: readonly (string | null)[]
  /** A step just taken: the pane's next load until then is that step, not a new entry. */
  moving: { pane: string; until: number } | null
}

/** How long a step may take to load. A step inside one page (a fragment, `pushState`) never loads. */
export const MOVE_MS = 3000

/** The most entries WebKit keeps. From here a new entry drops the oldest, and the length stays the same. */
export const FULL_LENGTH = 100

const nobody = (n: number): null[] => Array.from({ length: Math.max(n, 0) }, () => null)

export const startHistory = (len: number): WebHistory => ({ len, index: len - 1, top: len - 1, owners: nobody(len), moving: null })

/** Takes in a changed `history.length`: the window is at the last entry, and the new ones belong to `pane`. */
export function syncHistory(h: WebHistory, pane: string | null, len: number): WebHistory {
  if (len === h.len) return h
  if (len < h.index + 2) return startHistory(len)
  const kept = h.owners.slice(0, Math.min(h.top, len - 2) + 1)
  const added = Array.from({ length: len - kept.length }, () => pane)
  return { ...h, len, index: len - 1, top: len - 1, owners: [...kept, ...added] }
}

/** The pointer was over the pane's page, which may have moved in a way that leaves the length the same. */
export function pageUsed(h: WebHistory, pane: string): WebHistory {
  const last = h.len - 1
  if (h.top === last) {
    if (h.len < FULL_LENGTH || !h.owners.includes(null)) return h
    return { ...h, owners: h.owners.map((o) => o ?? pane) }
  }
  // Only from the entry before the last does a new entry leave the length the same.
  if (h.top !== last - 1) return h
  const mine = (i: number) => h.owners[i] === null || h.owners[i] === pane
  if (!mine(last) || !mine(h.top)) return h
  return { ...h, top: last, owners: [...h.owners.slice(0, last), pane] }
}

/** The pane's frame loaded a page after its first one. */
export function frameLoaded(h: WebHistory, pane: string, len: number, now: number): WebHistory {
  if (h.moving?.pane === pane) {
    const stepped = now <= h.moving.until
    h = { ...h, moving: null }
    if (stepped) return syncHistory(h, pane, len)
  }
  // One entry was dropped and one added, so the length is the same. At the end, the same length is a reload.
  if (len === h.len && h.index <= len - 2 && h.top >= len - 2)
    return { ...h, index: len - 1, top: len - 1, owners: [...h.owners.slice(0, len - 1), pane] }
  return syncHistory(h, pane, len)
}

/** The pane's frame is gone, and its entries lead nowhere. */
export const releaseFrame = (h: WebHistory, pane: string): WebHistory => ({
  ...h,
  owners: h.owners.map((o) => (o === pane ? null : o)),
  moving: h.moving?.pane === pane ? null : h.moving,
})

/** Whether the pane has an entry to step over from a place the window may be, and no such place has another pane's. */
export function canGo(h: WebHistory, pane: string, to: Direction): boolean {
  // Back steps over the entry the window is at, forward over the next one; there is none before the first.
  const from = to === 'back' ? Math.max(h.index, 1) : h.index + 1
  const crossed = h.owners.slice(from, (to === 'back' ? h.top : h.top + 1) + 1)
  return crossed.includes(pane) && crossed.every((o) => o === null || o === pane)
}

export function stepHistory(h: WebHistory, pane: string, to: Direction, now: number): WebHistory {
  if (!canGo(h, pane, to)) return h
  const move = (i: number) => (to === 'back' ? Math.max(i - 1, 0) : Math.min(i + 1, h.len - 1))
  return { ...h, index: move(h.index), top: move(h.top), moving: { pane, until: now + MOVE_MS } }
}

const sessionLength = () => (typeof history === 'undefined' ? 1 : history.length)

let state = startHistory(sessionLength())
/** The panes that have a frame. */
const frames = new Set<string>()
/** The pane whose page the pointer was last seen over, until it is seen leaving. */
let under: string | null = null
const listeners = new Set<() => void>()

function update(next: WebHistory) {
  if (next === state) return
  state = next
  listeners.forEach((l) => l())
}

/** Reads the session length now; new entries are `pane`'s, or nobody's. */
const noteHistory = (pane: string | null) => update(syncHistory(state, pane, sessionLength()))
const notePageUsed = (pane: string) => update(pageUsed(syncHistory(state, pane, sessionLength()), pane))

export const noteFrameLoaded = (pane: string) => update(frameLoaded(state, pane, sessionLength(), Date.now()))
export const noteFrameShown = (pane: string) => void frames.add(pane)
export function noteFrameGone(pane: string) {
  frames.delete(pane)
  if (under === pane) under = null
  update(releaseFrame(state, pane))
}

/** The pointer went over the pane's page, or left it. */
export function notePointer(pane: string, over: boolean) {
  // Entries added while it was over a page are that page's, including ones that load nothing. It can leave unseen,
  // straight out of the window. Entries added while it was over none are the only frame's, or nobody's.
  if (!over) notePageUsed(pane)
  else if (under !== null) notePageUsed(under)
  else noteHistory(frames.size === 1 ? [...frames][0] : null)
  under = over ? pane : null
}

/** Where the pane can go now. */
export const paneCan = (pane: string) => ({ back: canGo(state, pane, 'back'), forward: canGo(state, pane, 'forward') })

/** Steps the pane back or forward; false, and nothing moves, when it has nowhere to go. */
export function goInPane(pane: string, to: Direction): boolean {
  // A gesture steps with the pointer still over the page.
  if (under === pane) notePageUsed(pane)
  else noteHistory(pane)
  if (!canGo(state, pane, to)) return false
  update(stepHistory(state, pane, to, Date.now()))
  if (to === 'back') history.back()
  else history.forward()
  return true
}

export function useWebHistory(pane: string): { back: boolean; forward: boolean } {
  const h = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
    () => state,
  )
  return { back: canGo(h, pane, 'back'), forward: canGo(h, pane, 'forward') }
}
