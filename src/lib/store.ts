import { useSyncExternalStore } from 'react'
import { api } from './api'
import { current, emptyHistory, step, visitPlace, type History, type Place } from './history'
import { loadApp, readJson } from './persisted'
import { pinsFor, toggled, withPin, withoutPin, type PinsByRoot } from './pins'
import { viewFor, withRecentRoot, withoutRecentRoot, type ViewsByRoot } from './roots'
import type { SearchMode } from './search'
import { singleFlight } from './singleFlight'
import {
  blankView, foldersBetween, switchPane, viewOfPane, withFolders, withoutPane, type PaneView, type PaneViews,
} from './treePanes'
import { nextTreePaneId, TREE_PANE } from './panes'

export interface AppState {
  root: string | null
  recents: string[]
  selected: string | null
  respectIgnore: boolean
  expanded: string[]
  /** absolute path -> git status, for the current root's repo */
  git: Record<string, string>
  /** directories that contain at least one changed file */
  dirtyDirs: Set<string>
  /** bumped on every filesystem change batch under the root */
  tick: number
  changed: string[]
  error: string | null
  /** The note open in the editor, if any. */
  editPath: string | null
  /** A folder where the tree is asking for the name of a new note or folder. */
  creating: { parent: string; kind: 'note' | 'folder' } | null
  /** Pinned files of the current root. */
  pinned: string[]
  /** Pinned files of every root, persisted. */
  pinsByRoot: PinsByRoot
  /** Selection and expanded folders of every root, persisted. */
  viewsByRoot: ViewsByRoot
  /** Visited roots, folders and files of the active files pane, for back/forward; per session. */
  history: History<Place>
  /** The row last clicked in the active files pane. */
  cursor: string | null
  /** The files pane whose root, recents, expanded folders and history sit at the top level of this state. */
  activePane: string
  /** The other files panes' own views, by pane id. */
  panes: PaneViews
  /** A line the viewer should scroll to and flash once; set by search, not persisted. */
  jumpTo: { path: string; line: number } | null
  /** A request to focus the toolbar search box, optionally switching mode or filling the query; not persisted. */
  searchIntent: { mode?: SearchMode; query?: string; nonce: number } | null
}

const KEY = 'margin.state.v1'
const PERSISTED = ['root', 'recents', 'selected', 'respectIgnore', 'expanded', 'pinsByRoot', 'viewsByRoot', 'cursor', 'activePane', 'panes'] as const

function load(): Partial<AppState> {
  try {
    return loadApp(readJson(localStorage.getItem(KEY)))
  } catch {
    return {}
  }
}

let state: AppState = {
  root: null,
  recents: [],
  selected: null,
  respectIgnore: true,
  expanded: [],
  git: {},
  dirtyDirs: new Set(),
  tick: 0,
  changed: [],
  error: null,
  editPath: null,
  creating: null,
  pinned: [],
  pinsByRoot: {},
  viewsByRoot: {},
  history: emptyHistory,
  cursor: null,
  activePane: TREE_PANE,
  panes: {},
  jumpTo: null,
  searchIntent: null,
  ...load(),
}
state.pinned = pinsFor(state.pinsByRoot, state.root)

const listeners = new Set<() => void>()

function set(patch: Partial<AppState>) {
  if (patch.root !== undefined && patch.root !== state.root) {
    patch = { pinned: pinsFor(state.pinsByRoot, patch.root), ...patch }
  }
  state = { ...state, ...patch }
  const persisted = Object.fromEntries(PERSISTED.map((k) => [k, state[k]]))
  localStorage.setItem(KEY, JSON.stringify(persisted))
  listeners.forEach((l) => l())
}

export function useApp(): AppState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

export const getApp = () => state

export function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

function dirsOf(paths: string[]): Set<string> {
  const dirs = new Set<string>()
  for (const p of paths) {
    for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) dirs.add(p.slice(0, i))
  }
  return dirs
}

/** One `git status` at a time: a burst of fs batches costs one run in flight and one follow-up. */
export const refreshGit = singleFlight(async () => {
  const root = state.root
  if (!root) return
  const git = await api.gitStatus(root)
  if (state.root !== root) return
  set({ git, dirtyDirs: dirsOf(Object.keys(git)) })
})

/** Points the filesystem watcher and git status at the current root. */
async function followRoot() {
  if (!state.root) return
  try {
    await api.watchRoot(state.root)
    await refreshGit()
  } catch (e) {
    set({ error: String(e) })
  }
}

/** Sets the active pane's root. `record` false is for history navigation, which must not add entries. */
export async function setRoot(path: string, record = true) {
  try {
    const root = await api.canonicalize(path.trim())
    await api.listDir(root, true) // fails if not a directory
    const recents = withRecentRoot(state.recents, root)
    const viewsByRoot = state.root
      ? { ...state.viewsByRoot, [state.root]: { selected: state.selected, expanded: state.expanded } }
      : state.viewsByRoot
    const view = viewFor(viewsByRoot, root)
    const history = record ? visitPlace(state.history, { root, path: null }) : state.history
    set({ root, recents, viewsByRoot, ...view, history, error: null, git: {}, dirtyDirs: new Set() })
    await api.watchRoot(root)
    await refreshGit()
  } catch (e) {
    set({ error: String(e) })
  }
}

export const forgetRecentRoot = (root: string) => set({ recents: withoutRecentRoot(state.recents, root) })

/** Reattaches the watcher and git status for the root restored from storage. */
export async function resumeRoot() {
  if (!state.root) return
  try {
    await api.watchRoot(state.root)
    await refreshGit()
  } catch (e) {
    set({ error: String(e), root: null })
  }
}

export const select = (selected: string | null) =>
  set(
    selected && state.root
      ? { selected, cursor: selected, history: visitPlace(state.history, { root: state.root, path: selected }) }
      : { selected },
  )

function setPins(pinned: string[]) {
  if (!state.root) return
  set({ pinned, pinsByRoot: { ...state.pinsByRoot, [state.root]: pinned } })
}
export const pin = (path: string) => setPins(withPin(state.pinned, path))
export const unpin = (path: string) => setPins(withoutPin(state.pinned, path))
export const togglePin = (path: string) => setPins(toggled(state.pinned, path))

/** Moves through visited roots, folders and files without recording a new visit. */
export async function navigateHistory(dir: -1 | 1) {
  const history = step(state.history, dir)
  const place = current(history)
  if (history === state.history || !place) return
  set({ history })
  if (place.root !== state.root) await setRoot(place.root, false)
  if (state.root !== place.root || !place.path) return
  const expanded = withFolders(state.expanded, foldersBetween(place.root, place.path))
  if (place.dir) set({ cursor: place.path, expanded: withFolders(expanded, [place.path]) })
  else set({ selected: place.path, cursor: place.path, expanded })
}
export const setRespectIgnore = (respectIgnore: boolean) => set({ respectIgnore })
export const dismissError = () => set({ error: null })

export const setEditPath = (editPath: string | null) => set({ editPath })
export const setCreating = (creating: AppState['creating']) => set({ creating })
export const setJumpTo = (jumpTo: AppState['jumpTo']) => set({ jumpTo })

export const clearSearchIntent = () => set({ searchIntent: null })
export const requestSearch = (intent: { mode?: SearchMode; query?: string } = {}) =>
  set({ searchIntent: { ...intent, nonce: (state.searchIntent?.nonce ?? 0) + 1 } })

export function expand(path: string) {
  if (!state.expanded.includes(path)) set({ expanded: [...state.expanded, path] })
}

/** A click on a folder row: opens or closes it and records the visit. */
export function openDir(path: string) {
  const open = state.expanded.includes(path)
  set({
    cursor: path,
    expanded: open ? state.expanded.filter((p) => p !== path) : [...state.expanded, path],
    history: state.root ? visitPlace(state.history, { root: state.root, path, dir: true }) : state.history,
  })
}

const liveView = (): PaneView => ({
  root: state.root, recents: state.recents, cursor: state.cursor, expanded: state.expanded, history: state.history,
})

/** The view files pane `id` shows. */
export const paneView = (app: AppState, id: string): PaneView =>
  viewOfPane(
    { root: app.root, recents: app.recents, cursor: app.cursor, expanded: app.expanded, history: app.history },
    app.activePane, app.panes, id, app.recents,
  )

/** Makes `id` the active files pane: its root becomes the app's root. */
export function activatePane(id: string) {
  if (id === state.activePane) return
  const before = state.root
  const { panes, view } = switchPane(liveView(), state.activePane, state.panes, id, blankView(state.recents, state.root))
  set({ panes, activePane: id, ...view, ...(view.root !== before && { git: {}, dirtyDirs: new Set() }) })
  if (state.root !== before) void followRoot()
}

/** Creates a files pane showing `root` (default: the active pane's root), makes it active and returns its id. */
export function addTreePane(root: string | null = state.root): string {
  const id = nextTreePaneId([state.activePane, ...Object.keys(state.panes)])
  const recents = root ? withRecentRoot(state.recents, root) : state.recents
  const fresh = { ...blankView(recents, root), history: root ? visitPlace(emptyHistory, { root, path: null }) : emptyHistory }
  const { panes, view } = switchPane(liveView(), state.activePane, state.panes, id, fresh)
  set({ panes, activePane: id, ...view, git: {}, dirtyDirs: new Set() })
  void followRoot()
  return id
}

/** Forgets a closed files pane's view; when it was the active one the first pane takes over. */
export function removeTreePane(id: string) {
  if (id !== state.activePane) {
    if (id in state.panes) set({ panes: withoutPane(state.panes, id) })
    return
  }
  const view = state.panes[TREE_PANE]
  if (!view) return
  set({ panes: withoutPane(state.panes, TREE_PANE), activePane: TREE_PANE, ...view, git: {}, dirtyDirs: new Set() })
  void followRoot()
}

/** Drops stored views of files panes that are not in the dock. */
export function pruneTreePanes(open: readonly string[]) {
  const stale = Object.keys(state.panes).filter((id) => !open.includes(id) && id !== TREE_PANE)
  if (stale.length) set({ panes: stale.reduce(withoutPane, state.panes) })
}

export function onFsChanged(paths: string[]) {
  set({ tick: state.tick + 1, changed: paths })
  void refreshGit()
}
