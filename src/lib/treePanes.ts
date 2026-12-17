import { emptyHistory, type History, type Place } from './history'

/** What one files pane remembers. The active pane's view lives at the top level of the app state. */
export interface PaneView {
  root: string | null
  recents: string[]
  /** the row last clicked in this pane, a file or a folder */
  cursor: string | null
  expanded: string[]
  history: History<Place>
}
export type PaneViews = Record<string, PaneView>

export const blankView = (recents: string[], root: string | null = null): PaneView => ({
  root, recents, cursor: null, expanded: [], history: emptyHistory,
})

/** The view of pane `id`: the live one when it is the active pane, else its stored snapshot. */
export const viewOfPane = (live: PaneView, active: string, panes: PaneViews, id: string, recents: string[]): PaneView =>
  id === active ? live : panes[id] ?? blankView(recents)

/** Stores the live view under the active pane and takes `target`'s view out of storage (or `fresh` when it has none). */
export function switchPane(live: PaneView, active: string, panes: PaneViews, target: string, fresh: PaneView): { panes: PaneViews; view: PaneView } {
  const { [target]: stored, ...rest } = panes
  return { panes: { ...rest, [active]: live }, view: stored ?? fresh }
}

export function withoutPane(panes: PaneViews, id: string): PaneViews {
  const { [id]: _gone, ...rest } = panes
  return rest
}

/** Folders strictly between `root` and `path`, outermost first; empty when `path` is outside `root`. */
export function foldersBetween(root: string, path: string): string[] {
  if (!path.startsWith(`${root}/`)) return []
  const out: string[] = []
  for (let i = path.indexOf('/', root.length + 1); i !== -1; i = path.indexOf('/', i + 1)) out.push(path.slice(0, i))
  return out
}

export const withFolders = (expanded: string[], folders: string[]): string[] => [
  ...expanded,
  ...folders.filter((f) => !expanded.includes(f)),
]

/** The tab title of a files pane: the folder name of its root, or "Files" when it has none. */
export function treePaneTitle(root: string | null): string {
  const trimmed = (root ?? '').replace(/\/+$/, '')
  if (trimmed === '') return root ? '/' : 'Files'
  return trimmed.split('/').pop() || 'Files'
}
