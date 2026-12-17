export const HISTORY_CAP = 100

export interface History {
  entries: string[]
  /** index of the current entry; -1 when empty */
  index: number
}

export const emptyHistory: History = { entries: [], index: -1 }

/** Records a visit. Drops any forward entries; ignores a repeat of the current entry. */
export function visit(h: History, path: string): History {
  if (h.entries[h.index] === path) return h
  const kept = [...h.entries.slice(0, h.index + 1), path]
  const entries = kept.slice(-HISTORY_CAP)
  return { entries, index: entries.length - 1 }
}

export const canBack = (h: History) => h.index > 0
export const canForward = (h: History) => h.index < h.entries.length - 1

/** Moves one step back or forward without recording a visit. Returns h unchanged at an end. */
export function step(h: History, dir: -1 | 1): History {
  const index = h.index + dir
  return index < 0 || index >= h.entries.length ? h : { ...h, index }
}

export const current = (h: History): string | null => h.entries[h.index] ?? null
