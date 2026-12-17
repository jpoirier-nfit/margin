import { DockviewReact, type DockviewApi, type DockviewReadyEvent } from 'dockview-react'
import { open } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { useEffect, useRef, useState } from 'react'
import { ChangesPane } from './panes/ChangesPane'
import { GitPane } from './panes/GitPane'
import { RecentPane } from './panes/RecentPane'
import { UpdateBar } from './UpdateBar'
import { BridgeMovedBanner, ConnectClaude } from './ConnectClaude'
import { startBridge } from './lib/bridge'
import { QuickLook } from './QuickLook'
import { HistoryButtons, ShortcutsHelp, ThemeToggle, useGlobalShortcuts } from './ToolbarExtras'
import { useTheme } from './lib/theme'
import { SearchPane } from './panes/SearchPane'
import { TreePane } from './panes/TreePane'
import { ViewerPane } from './panes/ViewerPane'
import { useGitAutoSync, useGitRefresh } from './lib/gitStore'
import {
  dismissError, onFsChanged, requestSearch, resumeRoot, setRespectIgnore, setRoot, subscribe, useApp,
} from './lib/store'

const LAYOUT_KEY = 'margin.layout.v1'
const PANES = {
  tree: { title: 'Files', component: TreePane },
  viewer: { title: 'Preview', component: ViewerPane },
  recent: { title: 'Recent edits', component: RecentPane },
  git: { title: 'Git', component: GitPane },
  changes: { title: 'Changes', component: ChangesPane },
  search: { title: 'Search', component: SearchPane },
} as const
type PaneId = keyof typeof PANES

const components = Object.fromEntries(
  Object.entries(PANES).map(([id, p]) => [id, p.component]),
) as Record<PaneId, () => React.JSX.Element>

function defaultLayout(api: DockviewApi) {
  api.clear()
  api.addPanel({ id: 'tree', component: 'tree', title: PANES.tree.title })
  api.addPanel({
    id: 'viewer', component: 'viewer', title: PANES.viewer.title,
    position: { referencePanel: 'tree', direction: 'right' },
  })
  api.addPanel({
    id: 'recent', component: 'recent', title: PANES.recent.title,
    position: { referencePanel: 'viewer', direction: 'right' },
  })
  api.addPanel({
    id: 'git', component: 'git', title: PANES.git.title,
    position: { referencePanel: 'recent', direction: 'within' },
  })
  api.addPanel({
    id: 'changes', component: 'changes', title: PANES.changes.title,
    position: { referencePanel: 'recent', direction: 'below' },
  })
  api.addPanel({
    id: 'search', component: 'search', title: PANES.search.title,
    position: { referencePanel: 'tree', direction: 'within' },
    inactive: true,
  })
  api.getPanel('recent')?.api.setActive()
  api.getPanel('tree')?.api.setSize({ width: 280 })
  api.getPanel('recent')?.api.setSize({ width: 460 })
}

export default function App() {
  const app = useApp()
  const dock = useRef<DockviewApi | null>(null)
  const [input, setInput] = useState(app.root ?? '')
  const [, force] = useState(0)
  const theme = useTheme()
  useGlobalShortcuts()

  useEffect(() => setInput(app.root ?? ''), [app.root])
  useGitRefresh(app.root, app.tick)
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
    const off = listen<string[]>('fs-changed', (e) => onFsChanged(e.payload))
    return () => void off.then((f) => f())
  }, [])

  useEffect(() => startBridge(subscribe), [])

  const onReady = (e: DockviewReadyEvent) => {
    dock.current = e.api
    try {
      const saved = localStorage.getItem(LAYOUT_KEY)
      if (saved) e.api.fromJSON(JSON.parse(saved))
      else defaultLayout(e.api)
    } catch {
      defaultLayout(e.api)
    }
    e.api.onDidLayoutChange(() => {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(e.api.toJSON()))
      force((n) => n + 1)
    })
  }

  const togglePane = (id: PaneId) => {
    const api = dock.current
    if (!api) return
    const existing = api.getPanel(id)
    if (existing) api.removePanel(existing)
    else api.addPanel({ id, component: id, title: PANES[id].title })
  }

  useEffect(() => {
    const api = dock.current
    if (!app.searchIntent || !api) return
    const panel = api.getPanel('search') ?? api.addPanel({
      id: 'search', component: 'search', title: PANES.search.title,
      position: api.getPanel('tree') ? { referencePanel: 'tree', direction: 'within' } : undefined,
    })
    panel.api.setActive()
  }, [app.searchIntent])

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
          <select
            value=""
            onChange={(e) => e.target.value && void setRoot(e.target.value)}
            title="Recent roots"
          >
            <option value="">Recent roots</option>
            {app.recents.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </form>
        <label title="Hide files matched by .gitignore">
          <input
            type="checkbox"
            checked={app.respectIgnore}
            onChange={(e) => setRespectIgnore(e.target.checked)}
          />
          respect .gitignore
        </label>
        <span className="spacer" />
        {(Object.keys(PANES) as PaneId[]).map((id) => (
          <button
            key={id}
            className={dock.current?.getPanel(id) ? 'on' : ''}
            onClick={() => togglePane(id)}
          >
            {PANES[id].title}
          </button>
        ))}
        <button onClick={() => dock.current && defaultLayout(dock.current)}>Reset layout</button>
        <ConnectClaude />
        <ThemeToggle />
        <ShortcutsHelp />
        <UpdateBar />
      </div>
      {app.error && (
        <div className="error" onClick={dismissError}>{app.error} (click to dismiss)</div>
      )}
      <BridgeMovedBanner />
      <QuickLook />
      <DockviewReact
        className={`${theme === 'light' ? 'dockview-theme-light' : 'dockview-theme-abyss'} dock`}
        onReady={onReady}
        components={components}
      />
    </div>
  )
}
