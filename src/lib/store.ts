import { useSyncExternalStore } from 'react'
import { api } from './api'
import { BATCH_CAP, repoCache } from './gitCache'
import { current, emptyHistory, step, visitPlace, type History, type Place } from './history'
import { loadApp, readJson } from './persisted'
import { pinsFor, withPin, withoutPin, type PinsByRoot } from './pins'
import { viewFor, withRecentRoot, withoutRecentRoot, type ViewsByRoot } from './roots'
import type { SearchMode } from './search'
import {
  anchorFor, forgetRepoBoundaries, isWatched, isWithin, lookupRepo, movesRepoBoundary, repoScans,
  type RepoScanResult,
} from './repoSelect'
import { singleFlight } from './singleFlight'
import { flushNotes, remapDrafts, unsavedNotes } from './noteSaver'
import { remapPath } from './treeSelection'
import { confirmUnsaved } from './unsavedPrompt'
import {
  blankView, foldersBetween, switchPane, viewOfPane, withFolders, withoutPane, type PaneView, type PaneViews,
} from './treePanes'
import { nextTreePaneId, TREE_PANE } from './panes'
import {
  claimTab, closeAll, closeOthers, closeTab, dropTabs, emptyTabs, hideTab, isClaudeTab, isHiddenTab, isUnder, moveTab, openTab, openTabInBackground,
  promoteTab, restoreTabs, toSaved, unmarkTab, type OpenResult, type SavedTabs, type Tabs,
} from './tabs'
import { aiActive } from './presence'
import { rememberClosed, remapClosed, type ClosedTab } from './closedTabs'
import { remapWaiting, settleWaiting } from './waiting'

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
  /** Open files of the current root; `tabs.active` is `selected`. */
  tabs: Tabs
  /** Open tabs of every root, persisted. */
  tabsByRoot: Record<string, SavedTabs>
  /** Notes whose edits are not saved to disk yet. */
  dirtyNotes: string[]
  /** A short message about tabs (the cap was reached); not persisted. */
  tabNotice: string | null
  /** The note open in the editor, if any. */
  editPath: string | null
  /** A folder where the tree is asking for the name of a new note, folder or (any type) file. */
  creating: { parent: string; kind: 'note' | 'folder' | 'file' } | null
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
  /** A heading the Markdown preview of `path` should scroll to once; set by a link, not persisted. */
  anchorTo: { path: string; fragment: string } | null
  /** A request to focus the toolbar search box, optionally switching mode or filling the query; not persisted. */
  searchIntent: { mode?: SearchMode; query?: string; nonce: number } | null
  /** The home folder from the backend, for showing paths in `~` form; null until it is known. Not persisted. */
  home: string | null
  /** A row the active files pane should scroll into view once (a click on the preview's path); not persisted. */
  revealTo: string | null
}

const KEY = 'margin.state.v1'
const PERSISTED = ['root', 'recents', 'selected', 'respectIgnore', 'expanded', 'pinsByRoot', 'viewsByRoot', 'tabsByRoot', 'cursor', 'activePane', 'panes'] as const

function load(): Partial<AppState> {
  try {
    return loadApp(readJson(localStorage.getItem(KEY)))
  } catch {
    return {}
  }
}

const initial = load()
const noProtection = { pinned: [], dirty: [] }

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
  tabs: emptyTabs,
  tabsByRoot: {},
  dirtyNotes: [],
  tabNotice: null,
  history: emptyHistory,
  cursor: null,
  activePane: TREE_PANE,
  panes: {},
  jumpTo: null,
  anchorTo: null,
  searchIntent: null,
  home: null,
  revealTo: null,
  ...initial,
}
state.pinned = pinsFor(state.pinsByRoot, state.root)
state.tabs = restoreTabs(state.tabsByRoot[state.root ?? ''], state.root)
if (state.tabs.active) state.selected = state.tabs.active
else if (state.selected) state.tabs = openTab(state.tabs, state.selected, false, noProtection).tabs

const listeners = new Set<() => void>()

/** Tabs the cap never closes: pinned ones, notes with unsaved edits and the note open in the editor. */
const protectionOf = (s: Pick<AppState, 'dirtyNotes' | 'editPath'>, pinned: string[]) => ({
  pinned,
  dirty: s.editPath ? [...s.dirtyNotes, s.editPath] : s.dirtyNotes,
})
const protection = () => protectionOf(state, state.pinned)
/**
 * Keeps `selected` and the active tab in step. A change of root brings in that root's tabs; a change
 * of `selected` alone (history, a pane switch) shows that file in a tab, as a preview when it has none.
 */
function withTabs(before: AppState, patch: Partial<AppState>): Partial<AppState> {
  if (patch.tabs !== undefined) return patch
  const rootChanged = patch.root !== undefined && patch.root !== before.root
  if (!rootChanged && (patch.selected === undefined || patch.selected === before.selected)) return patch
  const root = rootChanged ? (patch.root ?? null) : before.root
  let tabs = rootChanged ? restoreTabs(before.tabsByRoot[root ?? ''], root) : before.tabs
  let selected = patch.selected === undefined ? before.selected : patch.selected
  if (rootChanged && tabs.active) selected = tabs.active
  if (selected !== null && tabs.active !== selected) {
    tabs = root && isUnder(root, selected)
      ? openTab(tabs, selected, false, protectionOf(before, pinsFor(before.pinsByRoot, root))).tabs
      : { ...tabs, active: null }
  } else if (selected === null && tabs.active !== null) tabs = { ...tabs, active: null }
  return { ...patch, tabs, selected }
}

function set(patch: Partial<AppState>) {
  if (patch.root !== undefined && patch.root !== state.root) {
    patch = { pinned: pinsFor(state.pinsByRoot, patch.root), ...patch }
  }
  patch = withTabs(state, patch)
  state = { ...state, ...patch }
  if (patch.tabs && state.root) {
    const { [state.root]: _old, ...others } = state.tabsByRoot
    state.tabsByRoot = patch.tabs.tabs.length ? { ...others, [state.root]: toSaved(patch.tabs) } : others
  }
  if (patch.tabs) settleWaiting(state.root, state.tabs)
  if (patch.root !== undefined || patch.selected !== undefined) queueMicrotask(() => void updateRepo())
  const persisted = Object.fromEntries(PERSISTED.map((k) => [k, state[k]]))
  try {
    localStorage.setItem(KEY, JSON.stringify(persisted))
  } catch {
    // Storage full or unavailable: the app keeps working on the state in memory.
  }
  listeners.forEach((l) => l())
}

export function useApp(): AppState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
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

/** Clears the git state of the previous root; `updateRepo` looks the new one up. */
const noRepo = (): Partial<AppState> => ({ repo: null, repoAnchor: null, scan: null, git: {}, dirtyDirs: new Set() })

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


/** Points the filesystem watcher and git status at the current root. */
async function followRoot() {
  if (!state.root) return
  try {
    await api.watchRoot(state.root)
    await updateRepo()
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
    forgetRepoBoundaries()
    set({ root, recents, viewsByRoot, ...view, history, error: null, ...noRepo() })
    await api.watchRoot(root)
    await pruneMissingTabs()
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
    await pruneMissingTabs()
  } catch (e) {
    set({ error: String(e), root: null })
  }
}

const REFUSED_NOTICE = 'Too many open tabs: close one to open another.'

/** The tab notice for a tab the cap closed to make room, if any. */
function roomNotice({ closedClaudeTab, closedHiddenTab }: OpenResult): string | null {
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  if (closedClaudeTab) return `Closed the tab Claude opened longest ago ("${name(closedClaudeTab)}") to make room; nothing was lost.`
  if (closedHiddenTab) return `Closed the hidden AI tab "${name(closedHiddenTab)}" to make room; nothing was lost.`
  return null
}

/**
 * Shows a file in the viewer and records the visit. A single click opens it in the preview tab; `permanent`
 * (double click, bridge, pin) keeps it open. A file that already has a tab only activates it. `background` (a bridge
 * open while the owner types in an unsaved note) adds the tab and leaves the shown file, the tree and history alone.
 */
export function openFile(path: string, permanent = false, source?: 'claude', background = false) {
  if (!state.root) return background ? undefined : set({ selected: path })
  const opened = background ? openTabInBackground(state.tabs, path, protection(), source) : openTab(state.tabs, path, permanent, protection(), source)
  if (opened.refused)
    return set({ tabNotice: source === 'claude' ? `The AI asked to open "${path.slice(path.lastIndexOf('/') + 1)}", but your tabs fill every place and Margin never closes them for the AI.` : REFUSED_NOTICE })
  const tabNotice = roomNotice(opened)
  if (background) return set({ tabs: opened.tabs, tabNotice })
  // An AI open leaves the tree's cursor where the owner put it.
  const cursor = source === 'claude' ? state.cursor : path
  set({ tabs: opened.tabs, selected: path, cursor, tabNotice, history: visitPlace(state.history, { root: state.root, path }) })
}

/** Whether the shown file is in a tab the AI opened: the tree then does not mark it as its selection. */
export const shownByAi = (app: Pick<AppState, 'selected' | 'tabs'>) =>
  app.selected !== null && app.tabs.tabs.some((t) => t.path === app.selected && t.source === 'claude')

/** Whether the owner has a note open in the editor: the shown file is the note being edited, saved or not (autosave
 *  saves a second after typing stops). Bridge display actions then open in the background. */
export const editingNote = (app: Pick<AppState, 'editPath' | 'selected'>) => app.editPath !== null && app.editPath === app.selected

/** Whether a tab counts as the AI's: Claude opened it and the owner has not pinned the file. */
export const isAiTab = (app: Pick<AppState, 'pinned'>, tab: { path: string; source?: 'claude' }) =>
  tab.source === 'claude' && !app.pinned.includes(tab.path)

/**
 * Closes a tab the AI opened (shown or hidden), for the bridge's `margin_close_my_tab`. A tab the owner opened or
 * pinned is never closed, nor a note with unsaved edits or the note in the editor.
 */
export function closeAiTab(path: string): 'closed' | 'not-ai' | 'unsaved' | 'editing' | 'none' {
  const tab = state.tabs.tabs.find((t) => t.path === path)
  if (!tab) return 'none'
  if (!isAiTab(state, tab)) return 'not-ai'
  if (state.dirtyNotes.includes(path) || unsavedNotes().includes(path)) return 'unsaved'
  if (path === state.editPath) return 'editing'
  setTabs(closeTab(state.tabs, path))
  return 'closed'
}

export const setTabNotice = (tabNotice: string | null) => set({ tabNotice })

export const select = (selected: string | null) => (selected ? openFile(selected) : set({ selected }))

/** Makes a tab the owner's: a double click on it. */
export const claimFileTab = (path: string) => {
  const tabs = claimTab(state.tabs, path)
  if (tabs !== state.tabs) set({ tabs })
}

/** Makes an open tab permanent. */
export const keepTab = (path: string) => {
  const tabs = promoteTab(state.tabs, path)
  if (tabs !== state.tabs) set({ tabs })
}

/** Applies a tab-list change and shows the tab that ends up active. A note being edited in a tab that closed or
 *  became hidden stops being edited. */
function setTabs(tabs: Tabs) {
  if (tabs === state.tabs) return
  const shownIn = (t: Tabs, p: string) => t.tabs.some((x) => x.path === p && !isHiddenTab(x))
  const closed = new Set(state.tabs.tabs.map((t) => t.path).filter((p) => !shownIn(tabs, p)))
  set({ tabs, selected: tabs.active, ...(state.editPath && closed.has(state.editPath) && { editPath: null }) })
}
/** Applies a close the owner asked for and remembers the closed tabs for `reopenFileTab`, the leftmost as the newest, so
 *  that reopening them one by one puts each back in its place. */
function closeByOwner(tabs: Tabs) {
  const { root } = state
  const gone = state.tabs.tabs.flatMap((t, index): ClosedTab[] =>
    root && !tabs.tabs.some((x) => x.path === t.path) ? [{ kind: 'tab', root, path: t.path, index }] : [])
  rememberClosed(...gone.reverse())
  setTabs(tabs)
}

/** Opens a closed tab again at `index` and shows it; false when the tab cap refuses it. It comes back permanent and the
 *  owner's. A pin outlives its tab, so a pinned file is still pinned. */
export function reopenFileTab(path: string, index: number): boolean {
  openFile(path, true)
  if (state.tabs.active !== path) return false
  const there = state.tabs.tabs[index]
  if (there) reorderTab(path, there.path)
  return true
}

/** Closes a tab. A tab Claude opened is hidden instead while the AI is active (it shows as a chip), unless `force`
 * (a chip's x, Option-click on a tab's x). A note with unsaved edits is saved first; when that is refused, the owner
 * is asked. */
export async function closeFileTab(path: string, force = false) {
  if (!force && aiActive() && state.tabs.tabs.some((t) => t.path === path && isClaudeTab(t))) return setTabs(hideTab(state.tabs, path))
  if (unsavedNotes().includes(path)) {
    const left = await flushNotes([path])
    const name = path.slice(path.lastIndexOf('/') + 1)
    const message = `"${name}" could not be saved. Close it anyway? Its text is kept until Margin quits and comes back when you open the note again.`
    if (left.length && !(await confirmUnsaved(message))) return
  }
  closeByOwner(closeTab(state.tabs, path))
}
/** Takes a tab out of the strip because its file moved to a split pane. It is not a close: Reopen Closed Tab does not
 *  bring it back, and an AI tab does not become a chip. A note with unsaved edits is saved first; false, and the tab
 *  stays, when that is refused. `move` opens the split pane; the tab stays when it returns false. */
export async function moveFileTabOut(path: string, move: () => boolean): Promise<boolean> {
  if (unsavedNotes().includes(path) && (await flushNotes([path])).length) {
    setTabNotice(`"${path.slice(path.lastIndexOf('/') + 1)}" could not be saved, so it was not moved.`)
    return false
  }
  if (!move()) return false
  setTabs(closeTab(state.tabs, path))
  return true
}
/** Shows a hidden tab again and makes it the active one. */
export const restoreTab = (path: string) => openFile(path)
export const closeOtherTabs = (path: string) => closeByOwner(closeOthers(state.tabs, path, protection()))
export const closeAllTabs = () => closeByOwner(closeAll(state.tabs, protection()))
export const reorderTab = (from: string, to: string) => set({ tabs: moveTab(state.tabs, from, to) })

/** Drops tabs whose file is gone, without a message. Called once the root is attached. */
export async function pruneMissingTabs() {
  const root = state.root
  const paths = state.tabs.tabs.map((t) => t.path)
  const missing = new Set(
    (await Promise.all(paths.map((p) => api.stat(p).then(() => null, () => p)))).filter((p): p is string => p !== null),
  )
  if (state.root === root && missing.size) setTabs(dropTabs(state.tabs, missing))
}

/** The note editor reports unsaved edits here: the tab shows a dot and stays open, and editing keeps the tab. */
export function setNoteDirty(path: string, dirty: boolean) {
  if (state.dirtyNotes.includes(path) === dirty) return
  set({ dirtyNotes: dirty ? [...state.dirtyNotes, path] : state.dirtyNotes.filter((p) => p !== path) })
  if (dirty) keepTab(path)
}

function setPins(pinned: string[]) {
  if (!state.root) return
  set({ pinned, pinsByRoot: { ...state.pinsByRoot, [state.root]: pinned } })
}
/** Pins a file. Pinning a tab Claude opened takes its mark off: the close protection no longer applies to it. */
export const pin = (path: string) => {
  setPins(withPin(state.pinned, path))
  const tabs = unmarkTab(state.tabs, path)
  if (tabs !== state.tabs) set({ tabs })
  keepTab(path)
}
export const unpin = (path: string) => setPins(withoutPin(state.pinned, path))
export const togglePin = (path: string) => (state.pinned.includes(path) ? unpin(path) : pin(path))

/** Moves through visited roots, folders and files without recording a new visit. */
export const navigateHistory = (dir: -1 | 1) => showPlace(step(state.history, dir))

/** The history moved to the nearest file viewed before (-1) or after (1) this place: folders, roots, the file already
 *  shown and files that are gone are passed over. Null when there is none, or the owner went elsewhere meanwhile. */
async function towardsFile(dir: -1 | 1): Promise<History<Place> | null> {
  const start = state.history
  let from = start
  for (let to = step(from, dir); to !== from; from = to, to = step(to, dir)) {
    const place = current(to)
    if (!place?.path || place.dir || place.path === state.selected) continue
    const there = await api.stat(place.path).then(() => true, () => false)
    if (state.history !== start) return null
    if (there) return to
  }
  return null
}

/** The file `navigateFiles` would show. */
export const fileTowards = async (dir: -1 | 1): Promise<string | null> => {
  const to = await towardsFile(dir)
  return to && (current(to)?.path ?? null)
}

/** Moves like `navigateHistory`, but only through files that still exist. One whose tab was closed opens again. */
export async function navigateFiles(dir: -1 | 1) {
  const to = await towardsFile(dir)
  if (to) await showPlace(to)
}

async function showPlace(history: History<Place>) {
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
export const showError = (e: unknown) => set({ error: String(e) })

let homeAsked: Promise<void> | null = null
/** Asks the backend for the home folder once; titles fall back to full paths until it answers or if it cannot. Every
 *  call waits for that one answer. */
export const loadHome = (): Promise<void> =>
  (homeAsked ??= api.homeDir().then(
    (home) => void (home && set({ home })),
    () => undefined, // Not in a Tauri window, or no home folder: paths show in full.
  ))

export function setEditPath(editPath: string | null) {
  set({ editPath })
  if (editPath) keepTab(editPath)
}
export const setCreating = (creating: AppState['creating']) => set({ creating })
export const setJumpTo = (jumpTo: AppState['jumpTo']) => set({ jumpTo })
export const setAnchorTo = (anchorTo: AppState['anchorTo']) => set({ anchorTo })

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
  set({ panes, activePane: id, ...view, ...(view.root !== before && noRepo()) })
  if (state.root !== before) void followRoot()
}

/** Creates a files pane showing `root` (default: the active pane's root), makes it active and returns its id. */
export function addTreePane(root: string | null = state.root): string {
  const id = nextTreePaneId([state.activePane, ...Object.keys(state.panes)])
  const recents = root ? withRecentRoot(state.recents, root) : state.recents
  const fresh = { ...blankView(recents, root), history: root ? visitPlace(emptyHistory, { root, path: null }) : emptyHistory }
  const { panes, view } = switchPane(liveView(), state.activePane, state.panes, id, fresh)
  set({ panes, activePane: id, ...view, ...noRepo() })
  void followRoot()
  return id
}

/** Forgets a closed files pane's view; when it was the active one the first pane takes over, with its
 *  stored view or, when it has none, a blank one. */
export function removeTreePane(id: string) {
  if (id !== state.activePane) {
    if (id in state.panes) set({ panes: withoutPane(state.panes, id) })
    return
  }
  if (id === TREE_PANE) return
  const view = state.panes[TREE_PANE] ?? blankView(state.recents)
  set({ panes: withoutPane(withoutPane(state.panes, TREE_PANE), id), activePane: TREE_PANE, ...view, ...noRepo() })
  void followRoot()
}

/** Drops stored views of files panes that are not in the dock; an active pane that is gone hands over to the first one. */
export function pruneTreePanes(open: readonly string[]) {
  const stale = Object.keys(state.panes).filter((id) => !open.includes(id) && id !== TREE_PANE)
  if (stale.length) set({ panes: stale.reduce(withoutPane, state.panes) })
  if (state.activePane !== TREE_PANE && !open.includes(state.activePane)) removeTreePane(state.activePane)
}

/** Shows a folder from a list (the repositories under the root): opens the folders down to it and makes it the
 *  selection the git panes read, without opening a tab for it. */
export function showFolder(path: string) {
  const root = state.root
  if (!root || !isUnder(root, path)) return
  set({
    expanded: withFolders(state.expanded, [...foldersBetween(root, path), path]),
    cursor: path,
    selected: path,
    tabs: { ...state.tabs, active: null },
  })
}

/** Shows a folder in the active files pane: opens the folders down to it and to it, and puts the cursor on it. The
 *  shown file and the tabs stay. */
export function revealFolder(path: string) {
  const root = state.root
  if (!root || (path !== root && !isUnder(root, path))) return
  const folders = path === root ? [] : [...foldersBetween(root, path), path]
  set({ expanded: withFolders(state.expanded, folders), cursor: path })
}

/**
 * The owner's click on the preview's path: shows `path` in the active files pane by opening the folders above it (and
 * a clicked folder itself), putting the cursor on it and asking its row to scroll into view. The shown file and the
 * tabs stay. False, and nothing changes, when `path` is outside the pane's root.
 */
export function revealInTree(path: string, isDir = false): boolean {
  const root = state.root
  if (!root || (path !== root && !isUnder(root, path))) return false
  const folders = path === root ? [] : [...foldersBetween(root, path), ...(isDir ? [path] : [])]
  set({ expanded: withFolders(state.expanded, folders), cursor: path, revealTo: path })
  return true
}

/** The row asked for by `revealTo` is in view: the request is done. */
export const clearRevealTo = () => set({ revealTo: null })

/** Points the selection, tabs, pins, open folders and the note being edited at where a move or rename
 *  put them (`pairs` of from and to); a path inside a moved folder moves with it. */
export function followMoves(pairs: [string, string][]) {
  if (pairs.length === 0) return
  const at = (p: string) => remapPath(p, pairs)
  const opt = (p: string | null) => (p === null ? null : at(p))
  const unique = (paths: string[]) => [...new Set(paths)]
  // A replace can move a file onto the path of another open tab: one tab per path remains.
  const moved = state.tabs.tabs.map((t) => ({ ...t, path: at(t.path) }))
  const tabs = {
    ...state.tabs,
    tabs: moved.filter((t, i) => moved.findIndex((x) => x.path === t.path) === i),
    active: opt(state.tabs.active),
    recent: unique(state.tabs.recent.map(at).reverse()).reverse(),
  }
  const pinned = unique(state.pinned.map(at))
  remapDrafts(at)
  remapClosed(at)
  remapWaiting(at)
  set({
    tabs,
    selected: tabs.active ?? opt(state.selected),
    cursor: opt(state.cursor),
    expanded: state.expanded.map(at),
    editPath: opt(state.editPath),
    dirtyNotes: unique(state.dirtyNotes.map(at)),
    pinned,
    pinsByRoot: state.root ? { ...state.pinsByRoot, [state.root]: pinned } : state.pinsByRoot,
  })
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

/** Relists every files pane when the window regains focus. The watcher follows only the active pane's root, so a
 *  file deleted from Finder under another pane's root left its row behind; coming back to Margin drops it. Returns
 *  the unsubscribe. */
export function refreshTreeOnFocus(target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>): () => void {
  const onFocus = () => onFsChanged([])
  target.addEventListener('focus', onFocus)
  return () => target.removeEventListener('focus', onFocus)
}

/** Whether a batch of changes can affect `repo`. A batch cut at the watcher's cap may hide some, so it counts. */
export function touchesRepo(repo: string | null, paths: string[]): boolean {
  return !!repo && (paths.length >= BATCH_CAP || paths.some((p) => isWithin(repo, p)))
}
