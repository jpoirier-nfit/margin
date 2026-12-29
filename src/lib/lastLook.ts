import { useEffect, useMemo, useState } from 'react'

/** One version of a file: a short hash a line, and the lines themselves while they are known. Only the hashes are ever
 *  saved, so after a restart a line's text is null until the file is shown with that line still in it. */
export interface Look {
  hashes: readonly string[]
  text: (string | null)[]
}

export interface LineRange {
  /** 1-based, both ends included. */
  start: number
  end: number
}

/** Lines removed, or replaced by a changed range that starts at the same line. */
export interface Cut {
  /** The line that now stands where they were. One past the end for the file's end. */
  line: number
  lines: number
  /** Null when the text is no longer known. */
  text: string | null
}

export interface LookChanges {
  /** Lines added or changed since the file was last marked seen. */
  ranges: LineRange[]
  cuts: Cut[]
  added: number
  removed: number
}

const KEY = 'margin.looks.v1'
/** A longer file is not tracked. */
export const MAX_LINES = 20_000
/** Lines kept over all files, about 1 MB: the files looked at longest ago go first, and other settings keep their room. */
export const TOTAL_LINES = 100_000
/** Above this many line pairs the changed stretch is marked whole instead of being lined up. */
const MAX_PAIRS = 4_000_000

/** FNV-1a, 32 bits. */
function hash(line: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < line.length; i++) h = Math.imul(h ^ line.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

/** The look of `text`, or null when it has too many lines to track. */
export function lookOf(text: string): Look | null {
  const lines = text.split('\n')
  return lines.length > MAX_LINES ? null : { hashes: lines.map(hash), text: lines }
}

/** Lines `a0` up to `a1` of one version stand where lines `b0` up to `b1` of the next do. 0-based, ends not included. */
interface Hunk { a0: number; a1: number; b0: number; b1: number }

function hunks(before: readonly string[], now: readonly string[]): Hunk[] {
  let top = 0
  while (top < before.length && top < now.length && before[top] === now[top]) top++
  let a = before.length
  let b = now.length
  while (a > top && b > top && before[a - 1] === now[b - 1]) {
    a--
    b--
  }
  const n = a - top
  const m = b - top
  if (n === 0 && m === 0) return []
  if (n * m > MAX_PAIRS) return [{ a0: top, a1: a, b0: top, b1: b }]
  // common[i * w + j]: the longest common run of lines from before[top + i] and now[top + j] on.
  const w = m + 1
  const common = new Uint16Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      common[i * w + j] = before[top + i] === now[top + j]
        ? common[(i + 1) * w + j + 1] + 1
        : Math.max(common[(i + 1) * w + j], common[i * w + j + 1])
  const out: Hunk[] = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    const fromI = i
    const fromJ = j
    while ((i < n || j < m) && !(i < n && j < m && before[top + i] === now[top + j])) {
      if (j >= m || (i < n && common[(i + 1) * w + j] >= common[i * w + j + 1])) i++
      else j++
    }
    out.push({ a0: top + fromI, a1: top + i, b0: top + fromJ, b1: top + j })
    while (i < n && j < m && before[top + i] === now[top + j]) {
      i++
      j++
    }
  }
  return out
}

/** What changed from `before` to `now`, or null when nothing did. */
export function compareLooks(before: Look, now: Look): LookChanges | null {
  const found = hunks(before.hashes, now.hashes)
  if (found.length === 0) return null
  const out: LookChanges = { ranges: [], cuts: [], added: 0, removed: 0 }
  for (const { a0, a1, b0, b1 } of found) {
    if (b1 > b0) out.ranges.push({ start: b0 + 1, end: b1 })
    if (a1 > a0) {
      const text = before.text.slice(a0, a1)
      out.cuts.push({ line: b0 + 1, lines: a1 - a0, text: text.includes(null) ? null : text.join('\n') })
    }
    out.added += b1 - b0
    out.removed += a1 - a0
  }
  return out
}

/** The first line of each change, in order: text put in the place of other text is one change. */
export const changeLines = ({ ranges, cuts }: Pick<LookChanges, 'ranges' | 'cuts'>): number[] =>
  [...new Set([...ranges.map((r) => r.start), ...cuts.map((c) => c.line)])].sort((a, b) => a - b)

/** Whether more than half of the lines of `now` are new or changed. Blank lines do not count: they stay the same when
 *  every paragraph around them is rewritten. */
export function isMostlyNew({ ranges }: LookChanges, now: Look): boolean {
  const filled = (lines: (string | null)[]) => lines.filter((l) => l === null || l.trim() !== '').length
  const changed = ranges.reduce((n, r) => n + filled(now.text.slice(r.start - 1, r.end)), 0)
  return changed * 2 > filled(now.text)
}

/** The changes to show. A file that is mostly new has no `ranges`: marking nearly every line says nothing. */
export interface SinceLook extends LookChanges {
  mostlyNew: boolean
}

function sinceLook(seen: Look, now: Look): SinceLook | null {
  const changes = compareLooks(seen, now)
  if (!changes) return null
  const mostlyNew = isMostlyNew(changes, now)
  return { ...changes, ranges: mostlyNew ? [] : changes.ranges, mostlyNew }
}

const TITLE_LINES = 30
const TITLE_WIDTH = 200

/** What hovering a removed-text indicator shows. */
export function removedTitle({ lines, text }: Cut): string {
  if (text === null) return `${lines} ${lines === 1 ? 'line' : 'lines'} removed. Their text is not kept after Margin closes.`
  const all = text.split('\n')
  const shown = all.slice(0, TITLE_LINES).map((l) => (l.length > TITLE_WIDTH ? `${l.slice(0, TITLE_WIDTH)}\u2026` : l))
  if (all.length > TITLE_LINES) shown.push(`\u2026 ${all.length - TITLE_LINES} more lines`)
  return `Removed:\n${shown.join('\n')}`
}

/** Each file as the owner last marked it seen, or first saw it. The most recently opened last. */
let looks: Map<string, Look> | null = null
const listeners = new Set<() => void>()

function load(): Map<string, Look> {
  const out = new Map<string, Look>()
  let saved: unknown = null
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
  } catch {
    // Storage unavailable or damaged: every file starts as never looked at.
  }
  for (const e of Array.isArray(saved) ? saved : [])
    if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') {
      const hashes = e[1].split(' ')
      out.set(e[0], { hashes, text: hashes.map(() => null) })
    }
  return out
}

const all = () => (looks ??= load())

export const seenLook = (path: string): Look | null => all().get(path) ?? null

/** Makes `look` the version later changes at `path` are marked against, which clears its marks. */
export function setSeen(path: string, look: Look) {
  const map = all()
  map.delete(path)
  map.set(path, look)
  let total = 0
  for (const l of map.values()) total += l.hashes.length
  for (const [p, l] of map) {
    if (total <= TOTAL_LINES) break
    map.delete(p)
    total -= l.hashes.length
  }
  try {
    localStorage.setItem(KEY, JSON.stringify([...map].map(([p, l]) => [p, l.hashes.join(' ')])))
  } catch {
    // Storage full or unavailable: looks last until the app closes.
  }
  for (const f of listeners) f()
}

/** The file at `path` was loaded as `now`: a first look counts as seen; a later one leaves the marks alone. */
function opened(path: string, now: Look) {
  const seen = seenLook(path)
  if (!seen) return setSeen(path, now)
  all().delete(path)
  all().set(path, seen)
  if (!seen.text.includes(null)) return
  // Lines still in the file give back the text a restart lost.
  let shift = 0
  let i = 0
  for (const h of [...hunks(seen.hashes, now.hashes), { a0: seen.hashes.length, a1: 0, b0: 0, b1: 0 }]) {
    for (; i < h.a0; i++) seen.text[i] = now.text[i + shift]
    i = h.a1
    shift = h.b1 - h.a1
  }
}

/** The owner saved a note over `before`: their own edits count as seen, and marks not yet cleared stay. */
export function recordOwnSave(path: string, before: string, after: string) {
  const old = lookOf(before)
  const now = lookOf(after)
  if (!now) return
  const seen = seenLook(path)
  if (!old || !seen) return setSeen(path, now)
  const marked = hunks(seen.hashes, old.hashes)
  const own = hunks(old.hashes, now.hashes)
  const hashes: string[] = []
  const text: (string | null)[] = []
  const take = (from: Look, start: number, end: number) => {
    for (let i = start; i < end; i++) {
      hashes.push(from.hashes[i])
      text.push(from.text[i])
    }
  }
  // Walks the old text: marked lines go back to what was seen, and the owner's lines go in as they are now.
  let m = 0
  let o = 0
  for (let k = 0; k <= old.hashes.length; k++) {
    while (m < marked.length && marked[m].b1 <= k && marked[m].b0 < k) m++
    while (o < own.length && own[o].a1 <= k && own[o].a0 < k) o++
    if (marked[m]?.b0 === k) take(seen, marked[m].a0, marked[m].a1)
    if (own[o]?.a0 === k) take(now, own[o].b0, own[o].b1)
    const isMarked = m < marked.length && marked[m].b0 <= k && k < marked[m].b1
    const isReplaced = o < own.length && own[o].a0 <= k && k < own[o].a1
    if (k < old.hashes.length && !isMarked && !isReplaced) take(old, k, k + 1)
  }
  setSeen(path, { hashes, text })
}

/**
 * What changed in the file at `path` since the owner marked it seen, the function to call with its text (null for a
 * file without any) on each load, and the one that marks the version shown as seen.
 */
export function useSinceLook(path: string): [SinceLook | null, (text: string | null) => void, () => void] {
  const [shown, setShown] = useState<{ path: string; look: Look } | null>(null)
  const [, redraw] = useState(0)
  useEffect(() => {
    const onChange = () => redraw((n) => n + 1)
    listeners.add(onChange)
    return () => void listeners.delete(onChange)
  }, [])

  const now = shown?.path === path ? shown.look : null
  const seen = seenLook(path)
  const since = useMemo(() => (seen && now ? sinceLook(seen, now) : null), [seen, now])
  const loaded = (text: string | null) => {
    const look = text === null ? null : lookOf(text)
    if (look) opened(path, look)
    setShown(look && { path, look })
  }
  return [since, loaded, () => now && setSeen(path, now)]
}
