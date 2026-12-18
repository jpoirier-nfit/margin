import { DockviewReact, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react'
import { open } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useRef, useState } from 'react'
import { ChangesPane } from './panes/ChangesPane'
import { GitPane } from './panes/GitPane'
import { RecentPane } from './panes/RecentPane'
import { UpdateBar } from './UpdateBar'
import { BridgeMovedBanner, ConnectClaude } from './ConnectClaude'
import { AiHiddenStrip, AiPresence } from './AiPresence'
import { HiddenMenu } from './HiddenMenu'
import { ConflictDialog, EDIT_MENU, FileOpsToast, useFileOpsShortcuts } from './FileOpsUI'
import { SettingsMenu } from './SettingsMenu'
import { startBridge } from './lib/bridge'
import { bindCloseTabToMenu } from './lib/closeTab'
import { flushNotes, unsavedNotes } from './lib/noteSaver'
import { confirmUnsaved } from './lib/unsavedPrompt'
import { QuickLook } from './QuickLook'
import { openGitAuthDialog } from './lib/gitAuth'
import { GitAuthDialog } from './panes/GitAuthDialog'
import { HistoryButtons, ShortcutsHelp, ThemeToggle, useGlobalShortcuts } from './ToolbarExtras'
import { useTheme } from './lib/theme'
import { SearchBox } from './SearchBox'
import { TreePane } from './panes/TreePane'
import { ViewerPane } from './panes/ViewerPane'
import { addPane, addFilesPane, ensureLockedPanes, guardLockedPanes, applyMinimums, balanceAtSash, balanceLayout, defaultLayout, dockAllFloating, setDock, snapFloatingDrag, togglePane } from './lib/dock'
import { PaneActions, PaneTab } from './PaneActions'
import { FilesStripActions, useViewShortcuts } from './ViewMenus'
import { bindFolderDrop } from './lib/viewMenus'
import { isBrokenLayout, isLockedPane, isTreePane, paneStatuses, PANE_TITLES, savedTreePanes, TREE_PANE, withoutPanels } from './lib/panes'
import { useGitAutoSync, useGitRefresh } from './lib/gitStore'
import { homeForm } from './lib/treePanes'
import {
  dismissError, forgetRecentRoot, loadHome, onFsChanged, pruneTreePanes, removeTreePane, requestSearch, resumeRoot, setRespectIgnore, setRoot, subscribe, useApp,
} from './lib/store'

const LAYOUT_KEY = 'margin.layout.v1'
const PANES = {
  tree: TreePane,
  viewer: ViewerPane,
  recent: RecentPane,
  git: GitPane,
  changes: ChangesPane,
} as const
type PaneId = keyof typeof PANES
const PANE_IDS = Object.keys(PANES) as PaneId[]
const REMOVED_PANES = ['search']

const components = PANES as unknown as Record<PaneId, React.FunctionComponent<IDockviewPanelProps>>

export default function App() {
  const app = useApp()
  const dock = useRef<DockviewApi | null>(null)
  const dockEl = useRef<HTMLDivElement>(null)
  const [input, setInput] = useState(app.root ?? '')
  const [, force] = useState(0)
  const [viewOpen, setViewOpen] = useState(false)
  const [rootsOpen, setRootsOpen] = useState(false)
  const theme = useTheme()
  useGlobalShortcuts()
  useFileOpsShortcuts()
  useViewShortcuts()

  useEffect(() => setInput(homeForm(app.root ?? '', app.home)), [app.root, app.home])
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

  useEffect(() => startBridge(subscribe), [])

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
    try {
      const saved = localStorage.getItem(LAYOUT_KEY)
      const layout = saved && withoutPanels(JSON.parse(saved), REMOVED_PANES)
      if (layout && !isBrokenLayout(layout)) e.api.fromJSON(layout as Parameters<DockviewApi['fromJSON']>[0])
      else {
        defaultLayout(e.api)
        savedTreePanes(layout).forEach((id) => addPane(e.api, id))
      }
    } catch {
      defaultLayout(e.api)
    }
    ensureLockedPanes(e.api)
    guardLockedPanes(e.api)
    bindFolderDrop(e.api)
    applyMinimums(e.api)
    pruneTreePanes(e.api.panels.map((p) => p.id))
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

  const pickFolder = async () => {
    const dir = await open({ directory: true, defaultPath: app.root ?? undefined })
    if (typeof dir === 'string') await setRoot(dir)
  }

  return (
    <div className="shell">
      <div className="toolbar">
        <HistoryButtons />
        <form
          className="rootbar"
          onSubmit={(e) => {
            e.preventDefault()
            void setRoot(input)
          }}
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Root folder, e.g. ~/dev/project (Enter to set)"
            spellCheck={false}
          />
          <button type="button" onClick={pickFolder}>Browse…</button>
          <span className="shortcuts-wrap">
            <button type="button" className={rootsOpen ? 'on' : ''} onClick={() => setRootsOpen(!rootsOpen)} title="Recent roots">
              Recent roots
            </button>
            {rootsOpen && (
              <>
                <div className="shortcuts-backdrop" onClick={() => setRootsOpen(false)} />
                <div className="menu-list roots-list">
                  {app.recents.length === 0 && <div className="empty">No recent roots yet.</div>}
                  {app.recents.map((r) => (
                    <div key={r} className={`menu-row${r === app.root ? ' current' : ''}`}>
                      <button
                        type="button"
                        title={r}
                        onClick={() => {
                          setRootsOpen(false)
                          void setRoot(r)
                        }}
                      >
                        {r}
                      </button>
                      <button type="button" className="menu-x" title="Remove from recent roots" onClick={() => forgetRecentRoot(r)}>
                        x
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </span>
        </form>
        <label title="Hide files matched by .gitignore">
          <input
            type="checkbox"
            checked={app.respectIgnore}
            onChange={(e) => setRespectIgnore(e.target.checked)}
          />
          respect .gitignore
        </label>
        <SearchBox />
        <span className="toolbar-right">
          <span className="shortcuts-wrap">
            <button className={viewOpen ? 'on' : ''} onClick={() => setViewOpen(!viewOpen)}>View</button>
            {viewOpen && (
              <>
                <div className="shortcuts-backdrop" onClick={() => setViewOpen(false)} />
                <div className="menu-list">
                  {paneStatuses(PANE_IDS, openPaneIds).map(({ id, open }) => (
                    <button key={id} disabled={isLockedPane(id)} title={isLockedPane(id) ? 'Always open' : undefined} onClick={() => togglePane(id)}>
                      <span className="menu-check">{open || isLockedPane(id) ? '✓' : ''}</span>
                      {PANE_TITLES[id]}
                    </button>
                  ))}
                  <button onClick={() => addFilesPane(app.root)}>
                    <span className="menu-check" />
                    Add files pane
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
                      if (dock.current) defaultLayout(dock.current)
                    }}
                  >
                    <span className="menu-check" />
                    Reset layout
                  </button>
                  <button onClick={() => { setViewOpen(false); openGitAuthDialog() }}>
                    <span className="menu-check" />
                    Git sign-in...
                  </button>
                  <HiddenMenu />
                </div>
              </>
            )}
          </span>
          <SettingsMenu onShowHidden={() => setViewOpen(true)} />
          <AiPresence />
          <ConnectClaude />
          <ThemeToggle />
          <ShortcutsHelp />
          <UpdateBar />
        </span>
      </div>
      {app.error && (
        <div className="error" onClick={dismissError}>{app.error} (click to dismiss)</div>
      )}
      <BridgeMovedBanner />
      <AiHiddenStrip />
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
