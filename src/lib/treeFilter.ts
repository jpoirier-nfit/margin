/** Which entries the files tree shows. The backend's matcher (`hidden.rs`) flags an entry `hidden`; this only
 *  reads that flag. Display only: nothing is removed from disk, and a path still opens, searches and selects. */

import { isInside } from './treeSelection'

export interface TreeFilter {
  /** "Show hidden files in the tree": hidden entries are drawn, dimmed. */
  showHidden: boolean
  /** Paths the tree keeps on screen even when hidden: the selection, the row being renamed, what the owner
   *  made this session. A folder holding one of them is kept too, so the path can be reached. */
  keep: readonly string[]
}

export function shownInTree(entry: { path: string; hidden: boolean }, filter: TreeFilter): boolean {
  if (filter.showHidden || !entry.hidden) return true
  return filter.keep.some((k) => isInside(entry.path, k))
}

/** The entries of one folder listing the tree draws, in their order. */
export const treeRows = <E extends { path: string; hidden: boolean }>(entries: E[], filter: TreeFilter): E[] =>
  entries.filter((e) => shownInTree(e, filter))

/** The paths of a pane the filter keeps: selected rows, the app's selected file and cursor, the row being renamed
 *  and what the owner's operations made this session. */
export function keptPaths(parts: {
  selection: readonly string[]
  selected: string | null
  cursor: string | null
  renaming: string | null
  made: readonly string[]
}): string[] {
  const one = [parts.selected, parts.cursor, parts.renaming].filter((p): p is string => !!p)
  return [...parts.selection, ...one, ...parts.made]
}
