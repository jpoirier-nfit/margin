import { useSyncExternalStore } from 'react'
import { api } from './api'
import { emptyHistory, step, visit, type History } from './history'
import { pinsFor, toggled, withPin, withoutPin, type PinsByRoot } from './pins'
import { viewFor, withRecentRoot, withoutRecentRoot, type ViewsByRoot } from './roots'
import type { SearchMode } from './search'
import { singleFlight } from './singleFlight'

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
  /** Visited files, back/forward. */
  history: History
  /** A line the viewer should scroll to and flash once; set by search, not persisted. */
  jumpTo: { path: string; line: number } | null
  /** A request to focus the search pane, optionally switching mode or filling the query; not persisted. */
  searchIntent: { mode?: SearchMode; query?: string; nonce: number } | null
}

const KEY = 'margin.state.v1'
const PERSISTED = ['root', 'recents', 'selected', 'respectIgnore', 'expanded', 'pinsByRoot', 'viewsByRoot', 'history'] as const

function load(): Partial<AppState> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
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
  jumpTo: null,
  searchIntent: null,
  ...load(),
}
state.pinned = pinsFor(state.pinsByRoot, state.root)

const listeners = new Set<() => void>()

function set(patch: Partial<AppState>) {
  if (patch.root !== undefined && patch.root !== state.root) {
    patch = { pinned: pinsFor(state.pinsByRoot, patch.root), history: emptyHistory, ...patch }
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

export async function setRoot(path: string) {
  try {
    const root = await api.canonicalize(path.trim())
    await api.listDir(root, true) // fails if not a directory
    const recents = withRecentRoot(state.recents, root)
    const viewsByRoot = state.root
      ? { ...state.viewsByRoot, [state.root]: { selected: state.selected, expanded: state.expanded } }
      : state.viewsByRoot
    const view = viewFor(viewsByRoot, root)
    set({ root, recents, viewsByRoot, ...view, error: null, git: {}, dirtyDirs: new Set() })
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
  set(selected ? { selected, history: visit(state.history, selected) } : { selected })

function setPins(pinned: string[]) {
  if (!state.root) return
  set({ pinned, pinsByRoot: { ...state.pinsByRoot, [state.root]: pinned } })
}
export const pin = (path: string) => setPins(withPin(state.pinned, path))
export const unpin = (path: string) => setPins(withoutPin(state.pinned, path))
export const togglePin = (path: string) => setPins(toggled(state.pinned, path))

/** Moves through visited files without recording a new visit. */
export function navigateHistory(dir: -1 | 1) {
  const history = step(state.history, dir)
  if (history === state.history) return
  set({ history, selected: history.entries[history.index] })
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

export function toggleExpanded(path: string) {
  const open = state.expanded.includes(path)
  set({ expanded: open ? state.expanded.filter((p) => p !== path) : [...state.expanded, path] })
}

export function onFsChanged(paths: string[]) {
  set({ tick: state.tick + 1, changed: paths })
  void refreshGit()
}
