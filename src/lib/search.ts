export type SearchMode = 'names' | 'contents' | 'both'

export const NAME_LIMIT = 50
export const CONTENT_LIMIT = 300

export const wantsNames = (mode: SearchMode) => mode !== 'contents'
export const wantsContents = (mode: SearchMode) => mode !== 'names'

/** Moves a selection by `delta` within `count` rows, stopping at both ends. */
export function moveIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0
  return Math.min(count - 1, Math.max(0, index + delta))
}

/** Splits `text` around a match given as UTF-8 byte offsets, as the backend reports them. */
export function splitByByteRange(text: string, start: number, end: number): [string, string, string] {
  const bytes = new TextEncoder().encode(text)
  const dec = new TextDecoder()
  const s = Math.min(Math.max(0, start), bytes.length)
  const e = Math.min(Math.max(s, end), bytes.length)
  return [dec.decode(bytes.slice(0, s)), dec.decode(bytes.slice(s, e)), dec.decode(bytes.slice(e))]
}

/** Directories from just below `root` down to the parent of `path`, plus `path` itself when `inclusive`. */
export function ancestorDirs(root: string, path: string, inclusive: boolean): string[] {
  if (!path.startsWith(`${root}/`)) return []
  const parts = path.slice(root.length + 1).split('/')
  const dirs = inclusive ? parts : parts.slice(0, -1)
  return dirs.map((_, i) => `${root}/${dirs.slice(0, i + 1).join('/')}`)
}

/** "showing first N" when a group filled its limit, since more results may exist. */
export function limitNote(count: number, limit: number): string | null {
  return count >= limit ? `showing first ${limit}` : null
}

export function parentOf(relPath: string): string {
  const i = relPath.lastIndexOf('/')
  return i < 0 ? '' : relPath.slice(0, i)
}
