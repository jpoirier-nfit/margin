import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  closeAiTab, editingNote, getApp, isAiTab, openFile, setTabNotice, type AppState,
} from './store'
import { noteActivity, type Activity } from './presence'
import type { BridgeStatus } from './bridgeNotice'
import type { RefSel } from './compare'
import { closeSplitPanes, getDock, isAiSplit, openSplitPane, previewHidden, showPreview, splitPath } from './dock'
import { isNote, kindOf } from './fileKind'
import { dropAiDiffUnlessOpen, getGit, selectionFor, showAiDiff, type GitState } from './gitStore'
import { dropMarkerUnlessShown, getLineMarker, subscribeLineMarker } from './lineMarker'
import { isSplitPane, isTreePane, MAX_SPLIT_PANES } from './panes'
import { dropSelectionUnlessShown } from './selection'
import { handlePanelRequest, isPanelRequest } from './panelPicture'
import { getSettings } from './settingsStore'
import { handlePaneRequest, prunePanes, pushPaneReports, subscribePanes, type PaneRequest } from './paneControlStore'
import { isHiddenTab, isUnder, MAX_TABS } from './tabs'
import { requestUpdateCheck } from './updateRequest'
import { addWaiting } from './waiting'

const DEBOUNCE_MS = 300

/** True while the note editor shows unsaved, saving, conflicted or not-saved text. */
function noteIsDirty(): boolean {
  if (typeof document === 'undefined') return false
  return document.querySelector('.note-status.unsaved, .note-status.saving, .note-status.conflict, .note-status.error') !== null
}

/**
 * Whether any note has edits not on disk: the open editor's, or a note in a background tab whose
 * save on close has not landed (it stays in `dirtyNotes` until it does).
 */
export function hasUnsavedNotes(app: Pick<AppState, 'editPath' | 'dirtyNotes'>, editorDirty: boolean): boolean {
  return (app.editPath !== null && editorDirty) || app.dirtyNotes.length > 0
}

export type TabKind = 'file' | 'diff' | 'note' | 'other'

/** What a preview tab shows: its diff, a note, a text file, or media (image, video, audio, PDF). */
export function tabKind(path: string, g: Pick<GitState, 'viewMode' | 'viewPath'>): TabKind {
  if (g.viewMode === 'diff' && g.viewPath === path) return 'diff'
  if (isNote(path)) return 'note'
  return ['image', 'video', 'audio', 'pdf'].includes(kindOf(path)) ? 'other' : 'file'
}

const paneKind = (id: string) => (isTreePane(id) ? 'files' : id === 'viewer' ? 'preview' : isSplitPane(id) ? 'split' : id)
const refText = (r: RefSel) => (r.kind === 'rev' ? r.value : r.kind)

/** The comparison the Changes pane shows, as plain strings. */
function gitView(app: AppState, g: GitState) {
  const sel = selectionFor(g, app.repo)
  if (!app.repo || !sel) return null
  return { repo: app.repo, base: refText(sel.base), compare: refText(sel.compare), mode: sel.mode, diffFile: g.viewMode === 'diff' ? g.viewPath : null }
}

/** Whether the owner is looking at the note in the editor: never while the preview is hidden. */
const noteInFront = (app: AppState) => editingNote(app) && !previewHidden()

/** What the bridge's `margin_get_state` reads: the UI as shown, never note text or a token. */
export function bridgeSnapshot(editorDirty = noteIsDirty()) {
  const app = getApp()
  const g = getGit()
  const dock = getDock()
  const focusedPane = dock?.activePanel?.id ?? null
  const previewShown = dock ? (dock.getPanel('viewer')?.api.isVisible ?? false) : true
  const tabs = app.tabs.tabs.map((t) => {
    const visible = !isHiddenTab(t) && t.path === app.tabs.active && previewShown
    return {
      path: t.path,
      kind: tabKind(t.path, g),
      openedBy: isAiTab(app, t) ? 'ai' : 'user',
      focused: visible && focusedPane === 'viewer',
      visible,
      hidden: isHiddenTab(t),
    }
  })
  const panes = (dock?.panels ?? []).map((p) => ({
    id: p.id,
    kind: paneKind(p.id),
    path: isSplitPane(p.id) ? splitPath(p) : null,
    openedBy: isAiSplit(p) ? 'ai' : 'user',
    focused: p.id === focusedPane,
    visible: p.api.isVisible,
  }))
  const editorNote = editorDirty && app.editPath !== null && !app.dirtyNotes.includes(app.editPath) ? [app.editPath] : []
  return {
    root: app.root,
    selected: app.selected,
    editPath: app.editPath,
    dirty: hasUnsavedNotes(app, editorDirty),
    pinned: app.pinned.filter((p) => typeof p === 'string'),
    dirtyNotes: [...app.dirtyNotes, ...editorNote],
    editingNote: noteInFront(app),
    tabs,
    panes,
    focusedPane,
    gitView: gitView(app, g),
    marker: getLineMarker(),
    splitCap: MAX_SPLIT_PANES,
    tabCap: MAX_TABS,
    aiPanels: getSettings().aiPanels,
  }
}

/** Shows `path` in a tab marked as the AI's; `background` only adds the tab. The tree stays where the owner left it:
 *  no folder opens, and its cursor, selection and scroll do not move. */
export function openFromBridge(path: string, background = false) {
  openFile(path, true, 'claude', background)
}

/** Lists a file just opened in the background as waiting, unless it is on screen or the tab cap refused it. */
function noteWaiting(path: string) {
  const { root, tabs } = getApp()
  const inTab = tabs.active !== path && tabs.tabs.some((t) => t.path === path)
  const inSplit = getDock()?.panels.some((p) => isSplitPane(p.id) && p.api.isVisible && splitPath(p) === path)
  if (root && inTab && !inSplit) addWaiting(root, path)
}

/** A display action from the bridge (the `bridge-open` event). `check_update` carries no path. */
export interface DisplayRequest {
  action?: 'open' | 'diff' | 'split' | 'close' | 'check_update'
  path?: string
  /** The repository holding `path`, for `diff`. */
  repo?: string
  base?: string | null
  direction?: 'right' | 'below'
  background?: boolean
}

/**
 * Carries out a display action. The backend checked the path and the rules already; this checks again that the path
 * is under the open folder (and a diff's under its repository), opens in the background while the note in the editor
 * is the file the owner is looking at (`noteInFront`), never closes the owner's tabs to make room, and closes only what
 * the AI opened. Open, diff and split bring a hidden preview back; close does not.
 */
export function handleDisplay(req: DisplayRequest) {
  // margin_check_for_updates: the toolbar runs its own Check for update; the owner installs from its dialog or not.
  if (req?.action === 'check_update') return requestUpdateCheck()
  const app = getApp()
  if (typeof req?.path !== 'string' || !app.root || !isUnder(app.root, req.path)) return
  const path = req.path
  const background = req.background === true || noteInFront(app)
  switch (req.action ?? 'open') {
    case 'open':
      openFromBridge(path, background)
      if (background) noteWaiting(path)
      return showPreview(background)
    case 'diff':
      if (typeof req.repo !== 'string' || !isUnder(req.repo, path)) return
      openFromBridge(path, background)
      if (getApp().tabs.tabs.some((t) => t.path === path)) showAiDiff(path, req.repo, typeof req.base === 'string' && req.base ? req.base : null)
      if (background) noteWaiting(path)
      return showPreview(background)
    case 'split':
      showPreview(true) // first, so the split opens beside it; the split pane takes the front
      if (openSplitPane(path, req.direction === 'below' ? 'below' : 'right', background) === 'full')
        setTabNotice(`The AI asked for another split pane; Margin shows at most ${MAX_SPLIT_PANES}.`)
      return
    case 'close':
      closeSplitPanes(path)
      closeAiTab(path)
      return
  }
}

/** Files on screen: the active preview tab and every split pane's file. */
function shownPaths(app: AppState): Set<string> {
  const shown = new Set((getDock()?.panels ?? []).filter((p) => isSplitPane(p.id)).map(splitPath).filter((p): p is string => p !== null))
  if (app.tabs.active) shown.add(app.tabs.active)
  return shown
}

/** Whether a `bridge-pane` request may drive `path`: a split pane of the AI's in the dock (`splits`) under the open folder. */
export const isAiPaneIn = (root: string | null, splits: ReadonlySet<string | null>) => (path: string) => root !== null && isUnder(root, path) && splits.has(path)

/** Pushes UI state to the backend bridge and handles its open requests. Returns a cleanup. */
export function startBridge(subscribe: (l: () => void) => () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = ''
  const push = () => {
    pushPaneReports()
    const snap = bridgeSnapshot()
    const json = JSON.stringify(snap)
    if (json === last) return
    last = json
    void invoke('bridge_report_state', { snapshot: snap }).catch(() => {})
  }
  const splitPaths = () => new Set((getDock()?.panels ?? []).filter(isAiSplit).map(splitPath))
  const schedule = () => {
    dropSelectionUnlessShown((p) => shownPaths(getApp()).has(p))
    dropMarkerUnlessShown((p) => shownPaths(getApp()).has(p))
    dropAiDiffUnlessOpen((p) => getApp().tabs.tabs.some((t) => t.path === p && !isHiddenTab(t)))
    if (getDock()) prunePanes((p) => splitPaths().has(p))
    clearTimeout(timer)
    timer = setTimeout(push, DEBOUNCE_MS)
  }
  const unsubscribe = subscribe(schedule)
  const unsubscribePanes = subscribePanes(schedule)
  const unsubscribeMarker = subscribeLineMarker(schedule)
  // The note editor keeps its dirty flag in component state, so it is polled rather than subscribed.
  const poll = setInterval(schedule, 1000)
  schedule()
  const off = listen<DisplayRequest>('bridge-open', (e) => handleDisplay(e.payload))
  const offActivity = listen<Activity>('bridge-activity', (e) => noteActivity(e.payload))
  const offPane = listen<PaneRequest>('bridge-pane', (e) => {
    if (isPanelRequest(e.payload)) return void handlePanelRequest(e.payload, getSettings().aiPanels, getDock())
    const root = getApp().root
    handlePaneRequest(e.payload, isAiPaneIn(root, splitPaths()))
  })
  // The bridge sends pane requests only while this listener is up, so a call made with no window, or while the page
  // reloads, fails at once instead of waiting and spending pane actions.
  const panesReady = (ready: boolean) => void invoke('bridge_panes_ready', { ready }).catch(() => {})
  void offPane.then(() => panesReady(true))
  const pageGone = () => panesReady(false)
  globalThis.addEventListener?.('pagehide', pageGone)
  void refreshActivity()
  return () => {
    clearTimeout(timer)
    clearInterval(poll)
    unsubscribe()
    unsubscribePanes()
    unsubscribeMarker()
    void off.then((f) => f())
    globalThis.removeEventListener?.('pagehide', pageGone)
    panesReady(false)
    void offPane.then((f) => f())
    void offActivity.then((f) => f())
  }
}

export const bridgeConnectCommand = () => invoke<string>('bridge_connect_command')
/** The prompt for an AI agent: how to connect, then the bridge's MCP instructions. It never holds the token. */
export const bridgeAgentPrompt = () => invoke<string>('bridge_agent_prompt')
/** Copies the agent prompt (Settings, For AI agents). */
export const copyAgentPrompt = async () => copyText(await bridgeAgentPrompt())
export const bridgeStatus = () => invoke<BridgeStatus | null>('bridge_status')
/** Reads the activity record (the full call count) into the presence store. */
export const refreshActivity = () => invoke<Activity | null>('bridge_activity').then(noteActivity, () => {})

/** Copies `text` without showing it. Falls back to a hidden textarea when the async API is refused. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    if (!ok) throw new Error('copy failed')
  }
}
