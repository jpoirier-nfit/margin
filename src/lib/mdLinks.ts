/**
 * What a link in rendered Markdown points at, worked out from its href and the file being viewed. Pure: no I/O.
 * The root and on-disk checks happen when the link is followed (`followLink.ts`).
 */

/** A longer href is refused, the same bound the bridge puts on a path. */
export const MAX_HREF_BYTES = 4096

export type LinkTarget =
  /** http or https on a host that is not `localhost` or `*.localhost`: opens in the browser. */
  | { kind: 'web'; url: string }
  /** `#fragment` in the same document: scrolls the preview to that heading. */
  | { kind: 'heading'; fragment: string }
  /** A file by absolute path, with a line (`#L42`, `#L42-L50`, `#L42-50`) or a heading to show once it is open. */
  | { kind: 'file'; path: string; line: number | null; heading: string | null }
  /** A relative file link where the viewed file's location is unknown. */
  | { kind: 'no-base' }
  /** Does nothing: no href, `#`, another scheme (`mailto:`, `javascript:`, `data:`), `//host`, a web link to a
   *  `localhost` host (the app's own origins are `*.localhost`), a bad escape. */
  | { kind: 'none' }

const NONE: LinkTarget = { kind: 'none' }
const SCHEME = /^([a-z][a-z0-9+.-]*):/i
const LINE = /^L(\d+)(?:-L?\d+)?$/

function decode(text: string): string | null {
  try {
    const out = decodeURIComponent(text)
    return out.includes('\0') ? null : out
  } catch {
    return null
  }
}

/** Collapses `.`, `..` and repeated slashes of an absolute path; `..` at `/` stays at `/`. */
export function normalizePath(path: string): string {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `/${out.join('/')}`
}

const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/'))

function webTarget(href: string): LinkTarget {
  let host: string
  try {
    host = new URL(href).hostname.replace(/\.$/, '')
  } catch {
    return NONE
  }
  return host === '' || host === 'localhost' || host.endsWith('.localhost') ? NONE : { kind: 'web', url: href }
}

/** The path of a `file:` URL with an empty or `localhost` host, plus its query and fragment; null for another host. */
function fileUrlRest(href: string): string | null {
  const after = href.slice('file:'.length)
  if (after.startsWith('///')) return after.slice(2)
  if (/^\/\/localhost\//i.test(after)) return after.slice('//localhost'.length)
  return null
}

/**
 * Resolves `href` against the directory of `from`, the absolute path of the file being viewed (null when unknown).
 * The path part is percent-decoded once and then normalised, so `%2e%2e` and `..` both climb, and the result can be
 * anywhere on disk: the caller checks it is inside the open folder. A query is dropped. A fragment `L<n>`,
 * `L<n>-L<m>` or `L<n>-<m>` is a line (the first one); any other fragment names a heading. Backslashes and `file.ts:42` have no
 * special meaning; a bare `file.ts:42` reads as a scheme and resolves to nothing.
 */
export function resolveLink(href: string | undefined, from: string | null): LinkTarget {
  if (!href || new TextEncoder().encode(href).length > MAX_HREF_BYTES) return NONE
  if (/^https?:/i.test(href)) return webTarget(href)
  let rest: string | null = href
  const scheme = SCHEME.exec(href)
  if (scheme) rest = scheme[1].toLowerCase() === 'file' ? fileUrlRest(href) : null
  else if (href.startsWith('//')) rest = null
  if (rest === null) return NONE

  const hashAt = rest.indexOf('#')
  const rawFragment = hashAt < 0 ? '' : rest.slice(hashAt + 1)
  let rawPath = hashAt < 0 ? rest : rest.slice(0, hashAt)
  const queryAt = rawPath.indexOf('?')
  if (queryAt >= 0) rawPath = rawPath.slice(0, queryAt)
  const path = decode(rawPath)
  const fragment = decode(rawFragment)
  if (path === null || fragment === null) return NONE

  const lineMatch = LINE.exec(fragment)
  const lineNo = lineMatch ? Number(lineMatch[1]) : 0
  const line = lineNo >= 1 ? lineNo : null
  const heading = lineMatch || fragment === '' ? null : fragment

  if (path === '') {
    if (line !== null) return from === null ? { kind: 'no-base' } : { kind: 'file', path: from, line, heading: null }
    return heading === null ? NONE : { kind: 'heading', fragment: heading }
  }
  if (path.startsWith('/')) return { kind: 'file', path: normalizePath(path), line, heading }
  if (from === null) return { kind: 'no-base' }
  return { kind: 'file', path: normalizePath(`${dirOf(from)}/${path}`), line, heading }
}

/** A path as the tooltip shows it: relative to `root` when inside it, else as is. */
export function shownPath(root: string | null, path: string): string {
  if (root === null) return path
  if (path === root) return '.'
  const prefix = root === '/' ? '/' : `${root}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}
