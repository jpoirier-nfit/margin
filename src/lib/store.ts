import { useSyncExternalStore } from 'react'
import { api } from './api'
import { BATCH_CAP, repoCache } from './gitCache'
import { emptyHistory, step, visit, type History } from './history'
import { pinsFor, toggled, withPin, withoutPin, type PinsByRoot } from './pins'
import { viewFor, withRecentRoot, withoutRecentRoot, type ViewsByRoot } from './roots'
import type { SearchMode } from './search'
import {
  anchorFor, forgetRepoBoundaries, isWatched, isWithin, lookupRepo, movesRepoBoundary, repoScans,
  type RepoScanResult,
} from './repoSelect'
import { singleFlight } from './singleFlight'

export interface AppState {
  root: string | null
  recents: string[]
  selected: string | null
  respectIgnore: boolean
  expanded: string[]
  /** The repository git panes read: the one holding the selection, else the one holding the root. */
  repo: string | null
  /** The path `repo` was looked up for. null until the lookup finishes; `repo` null after that means no repository. */
  repoAnchor: string | null
  /** Repositories below the root, listed while the anchor is outside any repository. */
  scan: RepoScanResult | null
  /** absolute path -> git status, for `repo` */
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
  repo: null,
  repoAnchor: null,
  scan: null,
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
  if (patch.root !== undefined || patch.selected !== undefined) queueMicrotask(() => void updateRepo())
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
  const repo = state.repo
  if (!repo) return
  repoCache.beginStatus(repo)
  const git = await api.gitStatus(repo)
  repoCache.putStatus(repo, git)
  if (state.repo !== repo) return
  set({ git, dirtyDirs: dirsOf(Object.keys(git)) })
})

let scanSeq = 0
let scanningRoot: string | null = null

/** Lists the repositories under the root for the "not a git repo" view. */
async function listRepos(root: string) {
  const known = repoScans.get(root)
  if (known) return state.scan === known ? undefined : set({ scan: known })
  if (scanningRoot === root) return
  const seq = ++scanSeq
  scanningRoot = root
  try {
    const found = await api.gitReposUnder(root)
    if (seq !== scanSeq || state.root !== root || state.repo !== null) return
    const scan = { ...found, root }
    repoScans.set(root, scan)
    set({ scan })
  } catch {
    // cancelled by a newer lookup, or the folder is unreadable: the list stays empty
  } finally {
    if (seq === scanSeq) scanningRoot = null
  }
}

/** Stops a running listing: a repository was found, or the root changed. */
function stopListing() {
  scanSeq++
  if (scanningRoot) void api.gitCancelRepoScan()
  scanningRoot = null
  if (state.scan) set({ scan: null })
}

let repoSeq = 0

/** Points `repo` at the repository holding the selection (or the root), keeping the old one until the lookup lands. */
export async function updateRepo(force = false) {
  const anchor = anchorFor(state.root, state.selected)
  if (!force && anchor === state.repoAnchor) return
  const seq = ++repoSeq
  if (!anchor) {
    stopListing()
    return set({ repo: null, repoAnchor: null, git: {}, dirtyDirs: new Set() })
  }
  const repo = await lookupRepo(anchor, api.gitRepoRoot)
  if (seq !== repoSeq) return
  if (repo === null) {
    if (state.root) void listRepos(state.root)
    return set({ repo: null, repoAnchor: anchor, git: {}, dirtyDirs: new Set() })
  }
  stopListing()
  if (repo === state.repo) return set({ repoAnchor: anchor })
  const cached = repoCache.get(repo)
  const status = cached?.status
  set({ repo, repoAnchor: anchor, git: status ?? {}, dirtyDirs: status ? dirsOf(Object.keys(status)) : new Set() })
  if (!status || cached.statusDirty || !isWatched(repo, state.root)) await refreshGit()
}

export async function setRoot(path: string) {
  try {
    const root = await api.canonicalize(path.trim())
    await api.listDir(root, true) // fails if not a directory
    const recents = withRecentRoot(state.recents, root)
    const viewsByRoot = state.root
      ? { ...state.viewsByRoot, [state.root]: { selected: state.selected, expanded: state.expanded } }
      : state.viewsByRoot
    const view = viewFor(viewsByRoot, root)
    forgetRepoBoundaries()
    set({ root, recents, viewsByRoot, ...view, error: null, repo: null, repoAnchor: null, scan: null, git: {}, dirtyDirs: new Set() })
    await api.watchRoot(root)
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
    await updateRepo()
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
  repoCache.noteChanges(paths)
  set({ tick: state.tick + 1, changed: paths })
  if (movesRepoBoundary(paths)) {
    forgetRepoBoundaries()
    void updateRepo(true)
  }
  if (touchesRepo(state.repo, paths)) void refreshGit()
}

/** Whether a batch of changes can affect `repo`. A batch cut at the watcher's cap may hide some, so it counts. */
export function touchesRepo(repo: string | null, paths: string[]): boolean {
  return !!repo && (paths.length >= BATCH_CAP || paths.some((p) => isWithin(repo, p)))
}
