/** Which entries the files tree shows. The backend's matcher (`hidden.rs`) flags an entry `hidden`; this only
 *  reads that flag. Display only: nothing is removed from disk, and a path still opens, searches and selects. */

import type { FileOpsState } from './fileOpsStore'
import { emptySelection, isInside } from './treeSelection'

export interface TreeFilter {
  /** "Show hidden files in the tree": hidden entries are drawn, dimmed. */
  showHidden: boolean
  /** Paths the tree keeps on screen even when hidden: the selection, the row being renamed, the clipboard, what the
   *  owner made this session. A folder holding one of them is kept too, so the path can be reached. */
  keep: readonly string[]
  /** The git status map. Untracked hidden files are already left out of it, so a hidden path in it is a tracked
   *  change, and it stays on screen. */
  git: Readonly<Record<string, string>>
  /** Folders holding a git change; a hidden one stays on screen. */
  dirtyDirs: ReadonlySet<string>
}

export function shownInTree(entry: { path: string; hidden: boolean }, filter: TreeFilter): boolean {
  if (filter.showHidden || !entry.hidden) return true
  if (filter.git[entry.path] || filter.dirtyDirs.has(entry.path)) return true
  return filter.keep.some((k) => isInside(entry.path, k))
}

/** The entries of one folder listing the tree draws, in their order. */
export const treeRows = <E extends { path: string; hidden: boolean }>(entries: E[], filter: TreeFilter): E[] =>
  entries.filter((e) => shownInTree(e, filter))

/** The tree's note when a listing has entries and the filter leaves out every one: null otherwise. */
export function allHiddenNote(entries: { path: string; hidden: boolean }[], filter: TreeFilter): string | null {
  if (!entries.length || treeRows(entries, filter).length) return null
  return `${entries.length} hidden. Show hidden files`
}

/** One files pane's filter: the switch, the git state, and the paths it keeps on screen: the pane's selected rows,
 *  the app's selected file and the pane's cursor, the row being renamed in this pane, the cut/copy clipboard and
 *  what the owner's operations made this session. */
export function filterOf(
  pane: string,
  showHidden: boolean,
  fo: Pick<FileOpsState, 'selections' | 'renaming' | 'clipboard' | 'made'>,
  app: { selected: string | null; git: Record<string, string>; dirtyDirs: ReadonlySet<string> },
  view: { cursor: string | null },
): TreeFilter {
  const selection = (fo.selections[pane] ?? emptySelection).paths
  const renaming = fo.renaming?.pane === pane ? fo.renaming.path : null
  const one = [app.selected, view.cursor, renaming].filter((p): p is string => !!p)
  return {
    showHidden,
    keep: [...selection, ...one, ...(fo.clipboard?.paths ?? []), ...fo.made],
    git: app.git,
    dirtyDirs: app.dirtyDirs,
  }
}
