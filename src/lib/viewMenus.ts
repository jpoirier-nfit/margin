/** The Files views' menus and keys as data: the toolbar's options menu, the strip's "+" menu, Cmd-T and Cmd-O, and
 *  dropping a folder from the tree onto the strip. `ViewMenus.tsx` renders them. */

import type { DockviewApi } from 'dockview-react'
import { open } from '@tauri-apps/plugin-dialog'
import { activeViewPlace, newViewHere, openFolderAsView, openRecentAsView, openViews, type ViewPlace } from './dock'
import type { MenuEntry } from './menuNav'
import type { FileOpsSettings } from './settings'
import { isTreePane } from './panes'
import type { AppState } from './store'
import { forgetRecentRoot, getApp, paneView, setRespectIgnore, setRoot } from './store'
import { withShowInTree } from './hidden'
import { getHidden, setHidden } from './hiddenStore'
import { isTextEntry } from './keys'
import type { Keyish } from './treeMenu'
import { homeForm } from './treePanes'

let picking = false
/** True while a folder picker from Open folder... or Browse... is open. */
export const isPicking = () => picking

/** Shows the folder picker once at a time; null when one is already open or the owner cancels. */
async function pickFolder(): Promise<string | null> {
  if (picking) return null
  picking = true
  try {
    const dir = await open({ directory: true, defaultPath: getApp().root ?? undefined })
    return typeof dir === 'string' ? dir : null
  } finally {
    picking = false
  }
}

/** The folder picker; the chosen folder opens as a new view, in `at` when given. */
export async function pickFolderAsView(at?: ViewPlace) {
  const dir = await pickFolder()
  if (dir) await openFolderAsView(dir, at)
}

/** The folder picker for the active view: the chosen folder becomes its root. */
export async function browseRoot() {
  const dir = await pickFolder()
  if (dir) await setRoot(dir)
}

/** The "Show hidden files in the tree" toggle: off leaves hidden files out of every files tree, on draws them dimmed.
 *  One global setting (`showInTree` in `margin.hidden.v1`), apart from which files count as hidden. */
export const treeHiddenEntry = (showInTree: boolean): MenuEntry => ({
  kind: 'item', id: 'hiddenInTree', label: 'Show hidden files in the tree', checked: showInTree, keepOpen: true,
  title: showInTree ? 'Hidden files show in the tree, dimmed' : 'Hidden files are left out of the tree; a folder holding only hidden files looks empty',
  onSelect: () => setHidden(withShowInTree(getHidden(), !getHidden().showInTree)),
})

/** The toolbar's "..." menu: Browse... and Recent roots act on the active view; the filters apply to every view. */
export function optionsMenu(
  app: Pick<AppState, 'recents' | 'root' | 'home' | 'respectIgnore'>,
  openRoots: (string | null)[],
  showHidden: () => void,
  showInTree: boolean,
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
    { kind: 'item', id: 'hidden', label: 'Hide system files...', title: 'Choose which system files are hidden', onSelect: showHidden },
    treeHiddenEntry(showInTree),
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

/** The "+" menu at the end of a Files tab strip. `here` is the root of the view shown in that strip, and new views
 *  open as tabs of `at`, that strip's group. The drag hint shows when the tree can drag folders. */
export function plusMenu(
  app: Pick<AppState, 'recents' | 'root' | 'home'>,
  openRoots: (string | null)[],
  here: string | null,
  at?: ViewPlace,
  canDragFolders = false,
): MenuEntry[] {
  return [
    {
      kind: 'item', id: 'newView', label: 'New view here', hint: 'Cmd-T',
      title: here ? `A new view of ${here}` : 'A new empty view', onSelect: () => newViewHere(here, at),
    },
    { kind: 'item', id: 'openFolder', label: 'Open folder...', hint: 'Cmd-O', title: 'Pick a folder to open as a new view', onSelect: () => void pickFolderAsView(at) },
    {
      kind: 'item', id: 'recent', label: 'Recent roots',
      sub: recentRootEntries(app, openRoots, (r, how) => openRecentAsView(r, how.alt, at), {
        title: (r, isOpen) => (isOpen ? `${r}: switches to its view; Option-click opens another` : r),
      }),
    },
    ...(canDragFolders ? [{ kind: 'sep' } as const, { kind: 'note', text: 'Or drag a folder onto the tab strip' } as const] : []),
  ]
}

/** The "+" menu of the strip `group`, for the view it shows; null when its shown tab is not a files view. The drag
 *  hint shows when the tree drags, as it does with file operations on and moving or copying allowed. */
export function stripMenu(app: AppState, group: ViewPlace['group'], ops: Pick<FileOpsSettings, 'master' | 'move' | 'copy'>): MenuEntry[] | null {
  const active = group.activePanel?.id
  if (!active || !isTreePane(active)) return null
  return plusMenu(app, openViews().map((v) => v.root), paneView(app, active).root, { group }, ops.master && (ops.move || ops.copy))
}

export type ViewKey = 'newView' | 'openFolder'

/** What stops Cmd-T and Cmd-O: typing in a field (or composing text with an input method), an open dialog
 *  (`MODAL_SELECTOR`), and, for Cmd-O, a folder picker that is already open. */
export interface KeyContext {
  inText: boolean
  modalOpen: boolean
}

/** Cmd-T makes a new view at the active root and Cmd-O opens a folder as a view, both in the active view's strip. */
export function viewKey(e: Keyish & { repeat?: boolean; isComposing?: boolean }, ctx: KeyContext): ViewKey | null {
  if (ctx.inText || ctx.modalOpen || e.isComposing || e.repeat || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null
  const key = e.key.toLowerCase()
  return key === 't' ? 'newView' : key === 'o' ? 'openFolder' : null
}

/** Runs the view key `e` stands for; false when it is not one, so the event is left alone. A Cmd-O while a picker
 *  is open is swallowed: `pickFolder` shows one picker at a time. */
export function handleViewKey(e: Keyish & { repeat?: boolean; isComposing?: boolean; preventDefault: () => void }, ctx: KeyContext): boolean {
  const cmd = viewKey(e, ctx)
  if (!cmd) return false
  e.preventDefault()
  if (cmd === 'newView') newViewHere(undefined, activeViewPlace())
  else void pickFolderAsView(activeViewPlace())
  return true
}

/** The dialogs that own the keyboard while open: the conflict question, the update and Git sign-in dialogs, quick
 *  look, Settings and Shortcuts each mark their root `aria-modal="true"`. */
export const MODAL_SELECTOR = '[aria-modal="true"]'

/** The context of a key press: the field it came from or the one with focus, and any open dialog in `page`. */
export const keyContextOf = (target: EventTarget | null, focused: Element | null, page: Pick<Document, 'querySelector'>): KeyContext => ({
  inText: isTextEntry(target) || isTextEntry(focused),
  modalOpen: page.querySelector(MODAL_SELECTOR) !== null,
})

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

/** Lets a folder dragged from a tree open as a view, as a tab where it is dropped on a Files tab strip. The drag
 *  is forgotten when any drag ends, wherever it ends. */
export function bindFolderDrop(
  api: Pick<DockviewApi, 'onUnhandledDragOver' | 'onDidDrop'>,
  page: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
) {
  const ids = (g?: { panels: { id: string }[] }) => g?.panels.map((p) => p.id) ?? []
  const over = api.onUnhandledDragOver((e) => {
    if (acceptsFolderDrop(e.target, ids(e.group), folderDrag)) e.accept()
  })
  const drop = api.onDidDrop((e) => {
    const dir = folderDrag
    endFolderDrag()
    // A drop on the strip has a tab index; one on pane content has none.
    if (e.group && e.index !== undefined && acceptsFolderDrop('tab', ids(e.group), dir)) void openFolderAsView(dir!, { group: e.group, index: e.index })
  })
  // A drop is handled before it clears; dragend comes last for any drag.
  const clearLater = () => setTimeout(endFolderDrag, 0)
  page.addEventListener('dragend', endFolderDrag, true)
  page.addEventListener('drop', clearLater, true)
  return () => {
    over.dispose()
    drop.dispose()
    page.removeEventListener('dragend', endFolderDrag, true)
    page.removeEventListener('drop', clearLater, true)
  }
}
