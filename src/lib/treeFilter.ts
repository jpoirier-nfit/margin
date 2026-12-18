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

/** One files pane's filter: the switch, plus the paths it keeps on screen (selected rows, the app's selected file and
 *  the pane's cursor, the row being renamed in this pane, what the owner's operations made this session). */
export function paneFilter(pane: string, showHidden: boolean, parts: {
  selection: readonly string[]
  selected: string | null
  cursor: string | null
  renaming: { pane: string; path: string } | null
  made: readonly string[]
}): TreeFilter {
  const renaming = parts.renaming?.pane === pane ? parts.renaming.path : null
  const one = [parts.selected, parts.cursor, renaming].filter((p): p is string => !!p)
  return { showHidden, keep: [...parts.selection, ...one, ...parts.made] }
}
