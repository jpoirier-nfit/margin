import { useEffect, useRef, useState } from 'react'

/** What a file held when the owner last looked at it: one short hash a line. The text itself is never saved. */
export type Look = readonly string[]

export interface LineRange {
  /** 1-based, both ends included. */
  start: number
  end: number
}

export interface LookChanges {
  /** Lines added or changed since the last look. */
  ranges: LineRange[]
  /** Lines that something was removed just before, with nothing put in its place. One past the end for the file's end. */
  cuts: number[]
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
  return lines.length > MAX_LINES ? null : lines.map(hash)
}

/** What changed from `before` to `now`, or null when nothing did. */
export function compareLooks(before: Look, now: Look): LookChanges | null {
  let top = 0
  while (top < before.length && top < now.length && before[top] === now[top]) top++
  let a = before.length
  let b = now.length
  while (a > top && b > top && before[a - 1] === now[b - 1]) {
    a--
    b--
  }
  if (a === top && b === top) return null
  const out: LookChanges = { ranges: [], cuts: [], added: 0, removed: 0 }
  const add = (from: number, to: number, removed: number) => {
    if (to > from) out.ranges.push({ start: from + 1, end: to })
    else if (removed > 0) out.cuts.push(from + 1)
    out.added += to - from
    out.removed += removed
  }
  const n = a - top
  const m = b - top
  if (n * m > MAX_PAIRS) {
    add(top, b, n)
    return out
  }
  // common[i * w + j]: the longest common run of lines from before[top + i] and now[top + j] on.
  const w = m + 1
  const common = new Uint16Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      common[i * w + j] = before[top + i] === now[top + j]
        ? common[(i + 1) * w + j + 1] + 1
        : Math.max(common[(i + 1) * w + j], common[i * w + j + 1])
  let i = 0
  let j = 0
  while (i < n || j < m) {
    const fromI = i
    const fromJ = j
    while ((i < n || j < m) && !(i < n && j < m && before[top + i] === now[top + j])) {
      if (j >= m || (i < n && common[(i + 1) * w + j] >= common[i * w + j + 1])) i++
      else j++
    }
    add(top + fromJ, top + j, i - fromI)
    while (i < n && j < m && before[top + i] === now[top + j]) {
      i++
      j++
    }
  }
  return out
}

/** Every saved look, the most recent last. */
let looks: Map<string, Look> | null = null

function load(): Map<string, Look> {
  const out = new Map<string, Look>()
  let saved: unknown = null
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
  } catch {
    // Storage unavailable or damaged: every file starts as never looked at.
  }
  for (const e of Array.isArray(saved) ? saved : [])
    if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') out.set(e[0], e[1].split(' '))
  return out
}

const all = () => (looks ??= load())
const same = (a: Look, b: Look) => a.length === b.length && a.every((h, i) => h === b[i])

export const lastLook = (path: string): Look | null => all().get(path) ?? null

export function recordLook(path: string, look: Look) {
  const map = all()
  const old = map.get(path)
  map.delete(path)
  map.set(path, look)
  if (old && same(old, look)) return
  let total = 0
  for (const l of map.values()) total += l.length
  for (const [p, l] of map) {
    if (total <= TOTAL_LINES) break
    map.delete(p)
    total -= l.length
  }
  try {
    localStorage.setItem(KEY, JSON.stringify([...map].map(([p, l]) => [p, l.join(' ')])))
  } catch {
    // Storage full or unavailable: looks last until the app closes.
  }
}

/** Notes as Margin last saved them, so the owner's own edits are never marked. */
const ownSaves = new Map<string, Look>()

export function recordOwnSave(path: string, text: string) {
  const look = lookOf(text)
  if (!look) return
  ownSaves.set(path, look)
  recordLook(path, look)
}

const pageOf = () => globalThis.document as Document | undefined

/**
 * What changed in the file at `path` since the owner last looked, and the function to call with its text (null for a
 * file without any) on each load. While the file stays open, changes are marked against the look before it was opened.
 * A load counts as a look only once the window shows it.
 */
export function useSinceLook(path: string): [LookChanges | null, (text: string | null) => void] {
  const [since, setSince] = useState<LookChanges | null>(null)
  const open = useRef<{ path: string; before: Look | null; now: Look | null }>({ path, before: null, now: null })

  useEffect(() => {
    open.current = { path, before: lastLook(path), now: null }
  }, [path])

  useEffect(() => {
    const page = pageOf()
    const onShow = () => {
      const { path: at, now } = open.current
      if (now && page?.visibilityState !== 'hidden') recordLook(at, now)
    }
    page?.addEventListener('visibilitychange', onShow)
    return () => page?.removeEventListener('visibilitychange', onShow)
  }, [])

  const loaded = (text: string | null) => {
    const now = text === null ? null : lookOf(text)
    const own = ownSaves.get(path)
    const before = now && own && same(own, now) ? now : (open.current.before ?? now)
    open.current = { path, before, now }
    setSince(before && now ? compareLooks(before, now) : null)
    if (now && pageOf()?.visibilityState !== 'hidden') recordLook(path, now)
  }
  return [since, loaded]
}
