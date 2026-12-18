/** The Files views' menus and keys as data: the toolbar's options menu, the strip's "+" menu, Cmd-T and Cmd-O, and
 *  dropping a folder from the tree onto the strip. `ViewMenus.tsx` renders them. */

import type { DockviewApi } from 'dockview-react'
import { open } from '@tauri-apps/plugin-dialog'
import { newViewHere, openFolderAsView, openRecentAsView } from './dock'
import type { MenuEntry } from './menuNav'
import { isTreePane } from './panes'
import type { AppState } from './store'
import { forgetRecentRoot, getApp, setRespectIgnore, setRoot } from './store'
import type { Keyish } from './treeMenu'
import { homeForm } from './treePanes'

/** The folder picker; the chosen folder opens as a new view. */
export async function pickFolderAsView() {
  const dir = await open({ directory: true, defaultPath: getApp().root ?? undefined })
  if (typeof dir === 'string') await openFolderAsView(dir)
}

/** The folder picker for the active view: the chosen folder becomes its root. */
export async function browseRoot() {
  const dir = await open({ directory: true, defaultPath: getApp().root ?? undefined })
  if (typeof dir === 'string') await setRoot(dir)
}

/** The toolbar's "..." menu: Browse... and Recent roots act on the active view; the filters apply to every view. */
export function optionsMenu(
  app: Pick<AppState, 'recents' | 'root' | 'home' | 'respectIgnore'>,
  openRoots: (string | null)[],
  showHidden: () => void,
): MenuEntry[] {
  return [
    { kind: 'item', id: 'browse', label: 'Browse...', title: 'Pick the root folder of this view', onSelect: () => void browseRoot() },
    {
      kind: 'item', id: 'recent', label: 'Recent roots',
      sub: recentRootEntries(app, openRoots, (r) => void setRoot(r), { onRemove: forgetRecentRoot }),
    },
    { kind: 'sep' },
    { kind: 'heading', text: 'Filters' },
    {
      kind: 'item', id: 'gitignore', label: 'Respect .gitignore', checked: app.respectIgnore, keepOpen: true,
      title: 'Hide files matched by .gitignore', onSelect: () => setRespectIgnore(!getApp().respectIgnore),
    },
    { kind: 'item', id: 'hidden', label: 'Hide system files...', title: 'Choose which system files are dimmed', onSelect: showHidden },
    { kind: 'sep' },
    { kind: 'note', text: 'Filters apply to all views' },
  ]
}

/** Recent roots as menu rows, in `~` form. Roots that some view shows are tagged "open". */
export function recentRootEntries(
  app: Pick<AppState, 'recents' | 'root' | 'home'>,
  openRoots: (string | null)[],
  pick: (root: string, how: { alt: boolean }) => void,
  extra: { onRemove?: (root: string) => void; title?: (root: string, isOpen: boolean) => string } = {},
): MenuEntry[] {
  if (app.recents.length === 0) return [{ kind: 'note', text: 'No recent roots yet.' }]
  return app.recents.map((r) => {
    const isOpen = openRoots.includes(r)
    return {
      kind: 'item',
      id: `recent:${r}`,
      label: homeForm(r, app.home),
      title: extra.title ? extra.title(r, isOpen) : r,
      ...(isOpen && { tag: 'open' }),
      current: r === app.root,
      onSelect: (how) => pick(r, how),
      ...(extra.onRemove && { onRemove: () => extra.onRemove!(r), removeLabel: `Remove ${homeForm(r, app.home)} from recent roots` }),
    }
  })
}

/** The "+" menu at the end of the Files tab strip. `here` is the root of the view it was opened from. */
export function plusMenu(app: Pick<AppState, 'recents' | 'root' | 'home'>, openRoots: (string | null)[], here: string | null): MenuEntry[] {
  return [
    {
      kind: 'item', id: 'newView', label: 'New view here', hint: 'Cmd-T',
      title: here ? `A new view of ${here}` : 'A new empty view', onSelect: () => newViewHere(here),
    },
    { kind: 'item', id: 'openFolder', label: 'Open folder...', hint: 'Cmd-O', title: 'Pick a folder to open as a new view', onSelect: () => void pickFolderAsView() },
    {
      kind: 'item', id: 'recent', label: 'Recent roots',
      sub: recentRootEntries(app, openRoots, (r, how) => openRecentAsView(r, how.alt), {
        title: (r, isOpen) => (isOpen ? `${r}: switches to its view; Option-click opens another` : r),
      }),
    },
    { kind: 'sep' },
    { kind: 'note', text: 'Or drag a folder onto the tab strip' },
  ]
}

export type ViewKey = 'newView' | 'openFolder'

/** Cmd-T makes a new view at the active root and Cmd-O opens a folder as a view, never while typing in a field. */
export function viewKey(e: Keyish & { repeat?: boolean }, inText: boolean): ViewKey | null {
  if (inText || e.repeat || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null
  const key = e.key.toLowerCase()
  return key === 't' ? 'newView' : key === 'o' ? 'openFolder' : null
}

/** Runs the view key `e` stands for; false when it is not one, so the event is left alone. */
export function handleViewKey(e: Keyish & { repeat?: boolean; preventDefault: () => void }, inText: boolean): boolean {
  const cmd = viewKey(e, inText)
  if (!cmd) return false
  e.preventDefault()
  if (cmd === 'newView') newViewHere()
  else void pickFolderAsView()
  return true
}

let folderDrag: string | null = null

/** Records what a tree drag carries: a single folder can be dropped on the Files tab strip; a file or several
 *  items cannot. */
export function startFolderDrag(paths: string[], entry: { path: string; is_dir: boolean }) {
  folderDrag = paths.length === 1 && paths[0] === entry.path && entry.is_dir ? entry.path : null
}
export const endFolderDrag = () => {
  folderDrag = null
}
export const draggedFolder = () => folderDrag

/** A tree folder may drop on the tabs or the empty strip of a group that holds a files view, not on pane content. */
export const acceptsFolderDrop = (target: string, groupPanels: readonly string[], folder: string | null) =>
  folder !== null && (target === 'tab' || target === 'header_space') && groupPanels.some(isTreePane)

/** Lets a folder dragged from a tree open as a view when dropped on a Files tab strip. */
export function bindFolderDrop(api: Pick<DockviewApi, 'onUnhandledDragOver' | 'onDidDrop'>) {
  const ids = (g?: { panels: { id: string }[] }) => g?.panels.map((p) => p.id) ?? []
  const over = api.onUnhandledDragOver((e) => {
    if (acceptsFolderDrop(e.target, ids(e.group), folderDrag)) e.accept()
  })
  const drop = api.onDidDrop((e) => {
    const dir = folderDrag
    endFolderDrag()
    // A drop on the strip has a tab index; one on pane content has none.
    if (e.index !== undefined && acceptsFolderDrop('tab', ids(e.group), dir)) void openFolderAsView(dir!)
  })
  return () => {
    over.dispose()
    drop.dispose()
  }
}
