import { isTextEntry } from './keys'
import type { Keyish } from './treeMenu'

/** One folder of a files pane's root path: what the breadcrumb shows and the folder it roots the pane at. */
export interface Crumb {
  label: string
  path: string
}

/** A folder of the path and whether the breadcrumb offers it as a link (see `canClimbTo`). */
export type LinkCrumb = Crumb & { link: boolean }

/**
 * A breadcrumb entry: a folder (`current` for the root itself; only a `link` folder is a button) or the "..." holding
 * the middle folders.
 */
export type CrumbItem =
  | (LinkCrumb & { kind: 'crumb'; current: boolean })
  | { kind: 'more'; hidden: LinkCrumb[] }

/** At most this many folders show in the breadcrumb; a longer path keeps the first one and the last two. */
export const MAX_CRUMBS = 4

/**
 * `path` without trailing slashes, when it is absolute and has no `.`, `..` or empty components; else null.
 * The pane's root is canonical, so this only refuses a path that did not come from canonicalization.
 */
export function canonicalRoot(path: string): string | null {
  if (!path.startsWith('/')) return null
  const trimmed = path.replace(/\/+$/, '')
  if (trimmed === '') return '/'
  const parts = trimmed.slice(1).split('/')
  return parts.every((p) => p !== '' && p !== '.' && p !== '..') ? trimmed : null
}

/** The folders from the disk root (or `~` for the home folder) down to `root`, outermost first; empty when `root` is not canonical. */
export function pathCrumbs(root: string, home: string | null): Crumb[] {
  const r = canonicalRoot(root)
  if (r === null) return []
  const h = home ? canonicalRoot(home) : null
  const underHome = h !== null && h !== '/' && (r === h || r.startsWith(`${h}/`))
  const base: Crumb = underHome ? { label: '~', path: h } : { label: '/', path: '/' }
  const rest = r.slice(underHome ? h.length : 0)
  const out = [base]
  let at = base.path === '/' ? '' : base.path
  for (const name of rest.split('/').filter(Boolean)) {
    at = `${at}/${name}`
    out.push({ label: name, path: at })
  }
  return out
}

/**
 * Whether a breadcrumb click or going up may root a pane at `path`. Never the disk root, `/Volumes`, the home folder
 * or a folder above it: a root there means watching and walking the whole home folder or disk. While the home folder
 * is unknown, no folder qualifies.
 */
export function canClimbTo(path: string, home: string | null): boolean {
  const p = canonicalRoot(path)
  const h = home ? canonicalRoot(home) : null
  if (p === null || h === null || p === '/' || p === '/Volumes') return false
  return h !== p && !h.startsWith(`${p}/`)
}

/** The breadcrumb for `root`: every folder, or with more than `max`, the first one, a "..." with the middle ones, and the last two. */
export function crumbItems(root: string, home: string | null, max = MAX_CRUMBS): CrumbItem[] {
  const all = pathCrumbs(root, home)
  const last = all.length - 1
  const linked = (c: Crumb, i: number): LinkCrumb => ({ ...c, link: i !== last && canClimbTo(c.path, home) })
  const item = (c: Crumb, i: number): CrumbItem => ({ kind: 'crumb', ...linked(c, i), current: i === last })
  if (all.length <= max) return all.map(item)
  const tailFrom = all.length - 2
  const hidden = all.slice(1, tailFrom).map((c, i) => linked(c, i + 1))
  return [item(all[0], 0), { kind: 'more', hidden }, item(all[tailFrom], tailFrom), item(all[last], last)]
}

/** The folder above `root`; null at `/` and for a root that is not canonical. */
export function parentDir(root: string): string | null {
  const r = canonicalRoot(root)
  if (r === null || r === '/') return null
  const i = r.lastIndexOf('/')
  return i === 0 ? '/' : r.slice(0, i)
}

/** The folder going up roots the pane at: the parent, when `canClimbTo` allows it; else null. */
export function upTarget(root: string, home: string | null): string | null {
  const up = parentDir(root)
  return up !== null && canClimbTo(up, home) ? up : null
}

/** Whether the tree shows a ".." row: whenever there is somewhere to go up to. */
export const showsUpRow = (root: string, home: string | null) => upTarget(root, home) !== null

/** A click on the ".." row goes up only on its first click, so a double click goes up one level. */
export const upRowGoes = (clickCount: number) => clickCount <= 1

/** Cmd-Up, never while typing in a field. */
export const isGoUpKey = (e: Keyish, inText: boolean) =>
  !inText && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'ArrowUp'

/**
 * The index focus moves to for a key in a list of `count` controls, or null when the key does not move it.
 * `row` lists (the breadcrumb) use Left and Right, `column` lists (the "..." menu) Up and Down; both take Home and End.
 */
export function focusStep(index: number, key: string, count: number, axis: 'row' | 'column'): number | null {
  if (count === 0) return null
  const [back, forward] = axis === 'row' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
  if (key === back) return Math.max(0, index - 1)
  if (key === forward) return Math.min(count - 1, index + 1)
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/** A key press in a files pane: Cmd-Up outside a text field goes up a level and keeps WebKit from scrolling. */
export function goUpOnKey(e: Keyish & { target: EventTarget | null; preventDefault(): void }, goUp: () => void): boolean {
  if (!isGoUpKey(e, isTextEntry(e.target))) return false
  e.preventDefault()
  goUp()
  return true
}
