/**
 * Back and forward for web panes. Every frame in Margin's window shares one session history, and a page's address and
 * history cannot be read from outside its frame. So Margin notes which pane made each entry, from the frame's load
 * events and `history.length`, and lets a pane step only over an entry of its own: one pane's Back never moves another.
 */

import { useSyncExternalStore } from 'react'

export type Direction = 'back' | 'forward'

export interface WebHistory {
  /** `history.length` when last read. */
  len: number
  /** Where the window is in the session history. */
  index: number
  /** `owners[i]` is the pane whose navigation made entry `i`; null for Margin's own, a removed frame's or an unknown one. */
  owners: readonly (string | null)[]
  /** A step just taken: the pane's next load until then is that step, not a new entry. */
  moving: { pane: string; until: number } | null
}

/** How long a step may take to load. A step inside one page (a fragment, `pushState`) never loads. */
export const MOVE_MS = 3000

const nobody = (n: number): null[] => Array.from({ length: Math.max(n, 0) }, () => null)

export const startHistory = (len: number): WebHistory => ({ len, index: len - 1, owners: nobody(len), moving: null })

/** Takes in a changed `history.length`: the entries after the current one are new and belong to `pane`. */
export function syncHistory(h: WebHistory, pane: string | null, len: number): WebHistory {
  if (len === h.len) return h
  if (len < h.index + 2) return startHistory(len)
  const added = Array.from({ length: len - h.index - 1 }, () => pane)
  return { ...h, len, index: len - 1, owners: [...h.owners.slice(0, h.index + 1), ...added] }
}

/** The pane's frame loaded a page after its first one. */
export function frameLoaded(h: WebHistory, pane: string, len: number, now: number): WebHistory {
  if (h.moving?.pane === pane) {
    const stepped = now <= h.moving.until
    h = { ...h, moving: null }
    if (stepped) return syncHistory(h, pane, len)
  }
  // One entry was dropped and one added, so the length is the same. At the end, the same length is a reload.
  if (len === h.len && h.index === len - 2) return { ...h, index: len - 1, owners: [...h.owners.slice(0, len - 1), pane] }
  return syncHistory(h, pane, len)
}

/** The pane's frame is gone, and its entries lead nowhere. */
export const releaseFrame = (h: WebHistory, pane: string): WebHistory => ({
  ...h,
  owners: h.owners.map((o) => (o === pane ? null : o)),
  moving: h.moving?.pane === pane ? null : h.moving,
})

export const canGo = (h: WebHistory, pane: string, to: Direction): boolean =>
  to === 'back' ? h.index > 0 && h.owners[h.index] === pane : h.owners[h.index + 1] === pane

export const stepHistory = (h: WebHistory, pane: string, to: Direction, now: number): WebHistory =>
  canGo(h, pane, to) ? { ...h, index: h.index + (to === 'back' ? -1 : 1), moving: { pane, until: now + MOVE_MS } } : h

const sessionLength = () => (typeof history === 'undefined' ? 1 : history.length)

let state = startHistory(sessionLength())
const listeners = new Set<() => void>()

function update(next: WebHistory) {
  if (next === state) return
  state = next
  listeners.forEach((l) => l())
}

/** Reads the session length now; new entries are `pane`'s, or nobody's. */
export const noteHistory = (pane: string | null) => update(syncHistory(state, pane, sessionLength()))
export const noteFrameLoaded = (pane: string) => update(frameLoaded(state, pane, sessionLength(), Date.now()))
export const noteFrameGone = (pane: string) => update(releaseFrame(state, pane))

/** Steps the pane back or forward; false, and nothing moves, when it has nowhere to go. */
export function goInPane(pane: string, to: Direction): boolean {
  noteHistory(pane)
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
