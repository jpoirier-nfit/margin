import { DockviewReact, type DockviewApi, type DockviewReadyEvent } from 'dockview-react'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useRef, useState } from 'react'
import { UpdateNotices, useUpdates } from './UpdateBar'
import { BridgeMovedBanner } from './ConnectClaude'
import { AiPresence } from './AiPresence'
import { HiddenMenu } from './HiddenMenu'
import { ConflictDialog, EDIT_MENU, FileOpsToast, useFileOpsShortcuts } from './FileOpsUI'
import { SettingsMenu } from './SettingsMenu'
import { startBridge } from './lib/bridge'
import { trackLineMarker } from './lib/lineMarkerDom'
import { trackSelection } from './lib/selectionDom'
import { bindCloseTabToMenu } from './lib/closeTab'
import { flushNotes, unsavedNotes } from './lib/noteSaver'
import { confirmUnsaved } from './lib/unsavedPrompt'
import { QuickLook } from './QuickLook'
import { openGitAuthDialog } from './lib/gitAuth'
import { GitAuthDialog } from './panes/GitAuthDialog'
import { HistoryButtons, useGlobalShortcuts } from './ToolbarExtras'
import { useTheme } from './lib/theme'
import { SearchBox } from './SearchBox'
import { components, PANES } from './paneComponents'
import { WebPaneMenu } from './WebPaneSettings'
import { getSettings } from './lib/settingsStore'
import {
  addFilesPane, balanceAtSash, balanceLayout, dockAllFloating, followActiveTab, lostLockedNotice, resetLayout, restoreLayout, setDock, snapFloatingDrag, togglePane,
} from './lib/dock'
import { PaneActions, PaneTab } from './PaneActions'
import { FilesStripActions, RootBar, useViewShortcuts } from './ViewMenus'
import { WaitingMenu } from './WaitingMenu'
import { bindFolderDrop } from './lib/viewMenus'
import { startSwipes } from './lib/swipe'
import { bindTabReturn } from './lib/tabSplit'
import { keepTreeWidth, parseTreeWidth } from './lib/treeWidth'
import { isTreePane, paneStatuses, PANE_TITLES, TREE_PANE } from './lib/panes'
import { useGitAutoSync, useGitRefresh } from './lib/gitStore'
import {
  dismissError, loadHome, onFsChanged, pruneTreePanes, refreshTreeOnFocus, removeTreePane, requestSearch, resumeRoot, setTabNotice, subscribe, useApp,
} from './lib/store'

const LAYOUT_KEY = 'margin.layout.v1'
const TREE_WIDTH_KEY = 'margin.treeWidth.v1'
type PaneId = keyof typeof PANES
const PANE_IDS = Object.keys(PANES) as PaneId[]
const REMOVED_PANES = ['search']


export default function App() {
  const app = useApp()
  const dock = useRef<DockviewApi | null>(null)
  const dockEl = useRef<HTMLDivElement>(null)
  const [, force] = useState(0)
  const [viewOpen, setViewOpen] = useState(false)
  const theme = useTheme()
  const updates = useUpdates()
  useGlobalShortcuts()
  useFileOpsShortcuts()
  useViewShortcuts()

  useGitRefresh(app.repo, app.tick)
  useGitAutoSync()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.altKey || e.ctrlKey) return
      const key = e.key.toLowerCase()
      if (key === 'f' && e.shiftKey) requestSearch({})
      else if (key === 'k' && !e.shiftKey) requestSearch({ mode: 'names' })
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    void resumeRoot()
    void loadHome()
    const off = listen<string[]>('fs-changed', (e) => onFsChanged(e.payload))
    return () => void off.then((f) => f())
  }, [])
  useEffect(() => refreshTreeOnFocus(window), [])

  useEffect(() => startBridge(subscribe), [])
  useEffect(() => trackSelection(), [])
  useEffect(() => trackLineMarker(), [])
  useEffect(() => startSwipes(), [])

  // Closing the window saves open notes first and asks before losing edits that could not be saved.
  useEffect(() => {
    let off: (() => void) | undefined
    try {
      void getCurrentWindow()
        .onCloseRequested(async (e) => {
          await flushNotes(unsavedNotes())
          const left = unsavedNotes().length
          if (!left) return
          const what = left === 1 ? 'A note has edits' : `${left} notes have edits`
          if (!(await confirmUnsaved(`${what} that could not be saved. Close Margin anyway? Those edits will be lost.`))) e.preventDefault()
        })
        .then((f) => (off = f), () => undefined)
    } catch {
      // Not running in a Tauri window (the screenshot harness).
    }
    return () => off?.()
  }, [])
  useEffect(() => void bindCloseTabToMenu(EDIT_MENU), [])

  useEffect(() => {
    const el = dockEl.current
    const onDoubleClick = (e: MouseEvent) => dock.current && balanceAtSash(dock.current, e.target)
    el?.addEventListener('dblclick', onDoubleClick)
    return () => el?.removeEventListener('dblclick', onDoubleClick)
  }, [])

  const onReady = (e: DockviewReadyEvent) => {
    dock.current = e.api
    setDock(e.api)
    const lost = lostLockedNotice(restoreLayout(e.api, () => localStorage.getItem(LAYOUT_KEY), REMOVED_PANES, getSettings().webBookmarks))
    if (lost) setTabNotice(lost)
    bindFolderDrop(e.api)
    bindTabReturn(e.api)
    pruneTreePanes(e.api.panels.map((p) => p.id))
    followActiveTab(e.api)
    const treeWidth = keepTreeWidth(e.api, parseTreeWidth(localStorage.getItem(TREE_WIDTH_KEY)))
    e.api.onDidRemovePanel((p) => isTreePane(p.id) && p.id !== TREE_PANE && removeTreePane(p.id))
    // A sash drag fires this on every frame: the save waits for a pause, and the View menu re-renders
    // only when the set of open panes changes.
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    let openIds = ''
    e.api.onDidLayoutChange(() => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(LAYOUT_KEY, JSON.stringify(e.api.toJSON()))
          const width = treeWidth()
          if (width !== undefined) localStorage.setItem(TREE_WIDTH_KEY, String(width))
        } catch {
          // Storage full or unavailable: the layout is not saved this time.
        }
      }, 300)
      const ids = e.api.panels.map((p) => p.id).sort().join('\n')
      if (ids !== openIds) {
        openIds = ids
        force((n) => n + 1)
      }
    })
  }

  const openPaneIds = PANE_IDS.filter((id) => dock.current?.getPanel(id))

  return (
    <div className="shell">
      <div className="toolbar">
        <span className="toolbar-left">
          <HistoryButtons />
          <RootBar onShowHidden={() => setViewOpen(true)} />
        </span>
        <SearchBox />
        <span className="toolbar-right">
          <WaitingMenu />
          <AiPresence />
          <span className="shortcuts-wrap">
            <button className={viewOpen ? 'on' : ''} onClick={() => setViewOpen(!viewOpen)}>View</button>
            {viewOpen && (
              <>
                <div className="shortcuts-backdrop" onClick={() => setViewOpen(false)} />
                <div className="menu-list">
                  {paneStatuses(PANE_IDS, openPaneIds).map(({ id, open }) => (
                    <button key={id} title={open ? 'Hide this pane' : 'Show this pane'} onClick={() => togglePane(id)}>
                      <span className="menu-check">{open ? '✓' : ''}</span>
                      {PANE_TITLES[id]}
                    </button>
                  ))}
                  <button onClick={() => addFilesPane(app.root)}>
                    <span className="menu-check" />
                    New Files view
                  </button>
                  <button onClick={() => dock.current && balanceLayout(dock.current)}>
                    <span className="menu-check" />
                    Balance panes
                  </button>
                  <button onClick={() => dock.current && dockAllFloating(dock.current)}>
                    <span className="menu-check" />
                    Dock all floating panes
                  </button>
                  <button
                    onClick={() => {
                      setViewOpen(false)
                      if (dock.current) resetLayout(dock.current, getSettings().webBookmarks)
                    }}
                  >
                    <span className="menu-check" />
                    Reset layout
                  </button>
                  <button onClick={() => { setViewOpen(false); openGitAuthDialog() }}>
                    <span className="menu-check" />
                    Git sign-in...
                  </button>
                  <WebPaneMenu onOpen={() => setViewOpen(false)} />
                  <HiddenMenu />
                </div>
              </>
            )}
          </span>
          <SettingsMenu updates={updates} />
        </span>
      </div>
      <UpdateNotices updates={updates} />
      {app.error && (
        <div className="error" onClick={dismissError}>{app.error} (click to dismiss)</div>
      )}
      <BridgeMovedBanner />
      <QuickLook />
      <GitAuthDialog />
      <ConflictDialog />
      <FileOpsToast />
      <div className="dock-layer">
      <DockviewReact
        className={`${theme === 'light' ? 'dockview-theme-light' : 'dockview-theme-abyss'} dock`}
        onReady={onReady}
        components={components}
        defaultTabComponent={PaneTab}
        leftHeaderActionsComponent={FilesStripActions}
        rightHeaderActionsComponent={PaneActions}
        floatingGroupBounds="boundedWithinViewport"
        transformFloatingGroupDrag={snapFloatingDrag}
        dndEdges={{ activationSize: { value: 28, type: 'pixels' }, size: { value: 30, type: 'percentage' } }}
        ref={dockEl}
      />
      </div>
    </div>
  )
}
