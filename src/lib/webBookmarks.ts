/** Web pane bookmarks: a name, an address `checkWebUrl` allows, and whether its pane is locked. Saved with the other
 *  settings (`webBookmarks` in `margin.settings.v1`). Pure list logic, no I/O. */

import { checkWebUrl } from './webUrl'

export interface WebBookmark {
  id: string
  name: string
  url: string
  /** A locked bookmark's pane shows a lock on its tab, asks before its x closes it, and survives Reset layout. */
  locked: boolean
}

export const MAX_BOOKMARKS = 50
export const MAX_BOOKMARK_NAME = 80
const ID = /^b[1-9][0-9]{0,8}$/

type Result = { ok: true; list: WebBookmark[]; id: string } | { ok: false; reason: string }
type AddResult = { ok: true; list: WebBookmark[]; id: string; seq: number } | { ok: false; reason: string }

/** The highest id number ever given out. */
const MAX_SEQ = 999_999_999

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A name as saved: trimmed, at most `MAX_BOOKMARK_NAME` characters, no control characters; null when not usable. */
function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const name = v.trim()
  return name.length > 0 && name.length <= MAX_BOOKMARK_NAME && !/[\u0000-\u001f\u007f]/.test(name) ? name : null
}

/** The saved list, keeping each entry whose id, name and address are sound; anything else is dropped. Never throws. */
export function parseBookmarks(v: unknown): WebBookmark[] {
  if (!Array.isArray(v)) return []
  const out: WebBookmark[] = []
  for (const x of v) {
    if (out.length === MAX_BOOKMARKS) break
    if (!isRecord(x) || typeof x.id !== 'string' || !ID.test(x.id) || out.some((b) => b.id === x.id)) continue
    const name = cleanName(x.name)
    const url = checkWebUrl(x.url)
    if (name === null || !url.ok || out.some((b) => b.url === url.url)) continue
    out.push({ id: x.id, name, url: url.url, locked: x.locked === true })
  }
  return out
}

/**
 * The number of the last id given out: the saved one, or the highest id in the list when that is higher. A new
 * bookmark takes the next number, so an id is never given out twice and a pane left open for a removed bookmark
 * never shows another one.
 */
export function bookmarkSeq(list: readonly WebBookmark[], saved: unknown): number {
  const n = typeof saved === 'number' && Number.isInteger(saved) && saved > 0 && saved <= MAX_SEQ ? saved : 0
  return Math.max(n, ...list.map((b) => Number(b.id.slice(1))))
}

function checked(list: readonly WebBookmark[], input: { name: string; url: string }, self?: string): { ok: true; name: string; url: string } | { ok: false; reason: string } {
  const name = cleanName(input.name)
  if (name === null) return { ok: false, reason: `Give the bookmark a name of 1 to ${MAX_BOOKMARK_NAME} characters.` }
  const url = checkWebUrl(input.url)
  if (!url.ok) return url
  const same = list.find((b) => b.url === url.url && b.id !== self)
  if (same) return { ok: false, reason: `"${same.name}" already opens this address.` }
  return { ok: true, name, url: url.url }
}

/** Adds a bookmark with the id after `seq` (`bookmarkSeq`); the result carries the new `seq` to save. */
export function addBookmark(list: readonly WebBookmark[], input: { name: string; url: string; locked?: boolean }, seq: number): AddResult {
  if (list.length >= MAX_BOOKMARKS) return { ok: false, reason: `Margin keeps at most ${MAX_BOOKMARKS} bookmarks.` }
  const next = bookmarkSeq(list, seq) + 1
  if (next > MAX_SEQ) return { ok: false, reason: 'No bookmark ids are left.' }
  const c = checked(list, input)
  if (!c.ok) return c
  const id = `b${next}`
  return { ok: true, id, seq: next, list: [...list, { id, name: c.name, url: c.url, locked: input.locked === true }] }
}

export function editBookmark(list: readonly WebBookmark[], id: string, input: { name: string; url: string }): Result {
  if (!list.some((b) => b.id === id)) return { ok: false, reason: 'That bookmark no longer exists.' }
  const c = checked(list, input, id)
  if (!c.ok) return c
  return { ok: true, id, list: list.map((b) => (b.id === id ? { ...b, name: c.name, url: c.url } : b)) }
}

export const removeBookmark = (list: readonly WebBookmark[], id: string) => list.filter((b) => b.id !== id)

export const setBookmarkLocked = (list: readonly WebBookmark[], id: string, locked: boolean) =>
  list.map((b) => (b.id === id ? { ...b, locked } : b))
