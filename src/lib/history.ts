export const HISTORY_CAP = 100

export interface History<T = string> {
  entries: T[]
  /** index of the current entry; -1 when empty */
  index: number
}

export const emptyHistory: History<never> = { entries: [], index: -1 }

/** Records an entry. Drops any forward entries; ignores a repeat of the current entry. */
export function visitBy<T>(h: History<T>, entry: T, same: (a: T, b: T) => boolean): History<T> {
  const last = h.entries[h.index]
  if (h.index >= 0 && same(last, entry)) return h
  const kept = [...h.entries.slice(0, h.index + 1), entry]
  const entries = kept.slice(-HISTORY_CAP)
  return { entries, index: entries.length - 1 }
}

export const visit = (h: History, path: string): History => visitBy(h, path, Object.is)

/** A place the user viewed: a root on its own, or a file or folder inside one. */
export interface Place {
  root: string
  path: string | null
  /** true when `path` is a folder */
  dir?: boolean
}

export const samePlace = (a: Place, b: Place) => a.root === b.root && a.path === b.path
export const visitPlace = (h: History<Place>, place: Place): History<Place> => visitBy(h, place, samePlace)

export const canBack = (h: History<unknown>) => h.index > 0
export const canForward = (h: History<unknown>) => h.index < h.entries.length - 1

/** Moves one step back or forward without recording a visit. Returns h unchanged at an end. */
export function step<T>(h: History<T>, dir: -1 | 1): History<T> {
  const index = h.index + dir
  return index < 0 || index >= h.entries.length ? h : { ...h, index }
}

export const current = <T>(h: History<T>): T | null => h.entries[h.index] ?? null
