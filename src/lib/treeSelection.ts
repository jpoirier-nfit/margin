/** The files tree's multi-selection, where a drop lands, and how paths follow a move. Pure; the tree
 *  pane holds one selection per pane. */

import { rangeSelected, toggleSelected } from './fileOps'

export interface TreeSelection {
  paths: string[]
  /** The row a Shift-click range starts from. */
  anchor: string | null
}

export const emptySelection: TreeSelection = { paths: [], anchor: null }

export interface ClickMods {
  meta: boolean
  shift: boolean
}

/** A click on `path`: plain selects only it, Cmd toggles it, Shift selects the range from the anchor
 *  over `visible` (the rows on screen, in tree order). */
export function clickSelection(sel: TreeSelection, path: string, mods: ClickMods, visible: string[]): TreeSelection {
  if (mods.shift) {
    const paths = rangeSelected(visible, sel.anchor, path)
    return { paths, anchor: sel.anchor && visible.includes(sel.anchor) ? sel.anchor : path }
  }
  if (mods.meta) return { paths: toggleSelected(sel.paths, path), anchor: path }
  return { paths: [path], anchor: path }
}

/** Cmd-A: every visible row of the pane. */
export const selectAll = (visible: string[]): TreeSelection => ({ paths: [...visible], anchor: visible[0] ?? null })

/** A right-click keeps a selection the row is part of, and otherwise selects only that row. */
export const contextSelection = (sel: TreeSelection, path: string): TreeSelection =>
  sel.paths.includes(path) ? sel : { paths: [path], anchor: path }

export const parentOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), 0)) || '/'
export const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
export const isInside = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`)

/** The paths that are not inside another of `paths`: an action on a folder covers what it holds, so a
 *  selection holding a folder and its contents (Select All over an expanded folder) acts on the folder. */
export const topLevel = (paths: string[]): string[] => paths.filter((p) => !paths.some((q) => q !== p && isInside(q, p)))

/** What the pointer is over: a row, or the pane background (null). */
export type DropOver = { path: string; isDir: boolean } | null

export type DropResult = { ok: true; dir: string } | { ok: false; dir: string | null; reason: string }

/** The folder a drop of `sources` lands in: a folder row is the folder, a file row its parent folder, the
 *  background the root. Refused, with the reason, when the folder is one of the dragged folders or inside
 *  one, when an item or the folder is outside the pane's root, or when a move would leave every item where it is. */
export function dropTarget(sources: string[], over: DropOver, root: string, copy: boolean): DropResult {
  const dir = over === null ? root : over.isDir ? over.path : parentOf(over.path)
  if (sources.length === 0) return { ok: false, dir, reason: 'Nothing is being dragged.' }
  if (!isInside(root, dir)) return { ok: false, dir, reason: 'That folder is outside the open folder.' }
  const outside = sources.find((s) => !isInside(root, s) || s === root)
  if (outside) return { ok: false, dir, reason: `"${nameOf(outside)}" is outside this pane's folder.` }
  const into = sources.find((s) => isInside(s, dir))
  if (into) return { ok: false, dir, reason: `"${nameOf(into)}" cannot go inside itself.` }
  if (!copy && sources.every((s) => parentOf(s) === dir)) return { ok: false, dir, reason: 'Already in this folder.' }
  return { ok: true, dir }
}

/** The folder a paste or a new item goes into: the selected folder, or the folder of the selected file. */
export function pasteTarget(target: { path: string; isDir: boolean } | null, root: string): string {
  if (!target) return root
  return target.isDir ? target.path : parentOf(target.path)
}

/** Where `p` is after the moves in `pairs` (from, to); a path inside a moved folder moves with it. */
export function remapPath(p: string, pairs: [string, string][]): string {
  for (const [from, to] of pairs) if (isInside(from, p)) return to + p.slice(from.length)
  return p
}
