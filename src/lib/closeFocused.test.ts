import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }))
vi.mock('@tauri-apps/api/menu', () => ({}))
const dialog = vi.hoisted(() => ({ asked: 0, answer: false }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: async () => (dialog.asked++, dialog.answer) }))

class FakeElement {
  isContentEditable = false
  constructor(public tagName: string) {}
  closest() {
    return null
  }
}
vi.stubGlobal('HTMLElement', FakeElement)
const doc = { activeElement: null as FakeElement | null }
vi.stubGlobal('document', doc)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

const { closeActiveTab } = await import('./closeTab')
const { setDock } = await import('./dock')
const { reopenClosedTab } = await import('./reopenTab')
const { closeAllTabs, getApp, openFile, setRoot } = await import('./store')
const { setWebBookmarks } = await import('./settingsStore')

interface FakePanel {
  id: string
  params?: Record<string, unknown>
  api: { close: () => void; setActive: () => void }
}
const SHOWN = '/a/shown.md'
const SPLIT = '/a/split.md'
let clock = 1_000_000
let dock: { panels: FakePanel[]; activePanel?: FakePanel; getPanel: (id: string) => FakePanel | undefined; addPanel: (o: Omit<FakePanel, 'api'>) => void }
const ids = () => dock.panels.map((p) => p.id)
const tabs = () => getApp().tabs.tabs.map((t) => t.path)
const press = async (focused: string) => {
  dock.activePanel = dock.getPanel(focused)
  closeActiveTab()
  await new Promise((r) => setTimeout(r, 0))
}

beforeEach(async () => {
  clock += 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  doc.activeElement = null
  dialog.asked = 0
  dialog.answer = false
  dock = {
    panels: [],
    getPanel: (id) => dock.panels.find((p) => p.id === id),
    addPanel: (o) => {
      const panel: FakePanel = { ...o, api: { close: () => void dock.panels.splice(dock.panels.indexOf(panel), 1), setActive: () => (dock.activePanel = panel) } }
      dock.panels.push(panel)
    },
  }
  for (const id of ['tree', 'tree:2', 'viewer', 'recent', 'git', 'changes']) dock.addPanel({ id })
  dock.addPanel({ id: 'split:1', params: { path: SPLIT, direction: 'below', owner: true } })
  setDock(dock as unknown as DockviewApi)
  await setRoot('/a')
  closeAllTabs()
  openFile(SHOWN, true)
})

describe('Cmd-W closes what has focus', () => {
  it('a focused split pane, not the preview tab, and Cmd-Shift-T brings it back on its side', async () => {
    await press('split:1')
    expect(ids()).not.toContain('split:1')
    expect(tabs()).toEqual([SHOWN])
    await reopenClosedTab()
    expect(dock.panels.find((p) => p.params?.path === SPLIT)?.params).toMatchObject({ direction: 'below' })
  })

  it('the shown file tab while the preview has focus', async () => {
    await press('viewer')
    expect(tabs()).toEqual([])
    expect(ids()).toContain('split:1')
    expect(ids()).toContain('viewer')
  })

  it('a focused extra Files view', async () => {
    await press('tree:2')
    expect(ids()).not.toContain('tree:2')
    expect(tabs()).toEqual([SHOWN])
  })

  it.each(['tree', 'recent', 'git', 'changes'])('nothing while %s, which has no close button, has focus', async (id) => {
    const before = ids()
    await press(id)
    expect(ids()).toEqual(before)
    expect(tabs()).toEqual([SHOWN])
  })

  it('a locked web pane only after asking', async () => {
    setWebBookmarks([{ id: 'b1', name: 'Dash', url: 'http://127.0.0.1:8080/', locked: true }])
    dock.addPanel({ id: 'web:1', params: { bookmark: 'b1' } })
    await press('web:1')
    expect(dialog.asked).toBe(1)
    expect(ids()).toContain('web:1')
    clock += 1000
    dialog.answer = true
    await press('web:1')
    expect(ids()).not.toContain('web:1')
    expect(tabs()).toEqual([SHOWN])
  })

  it('nothing while typing in a field', async () => {
    doc.activeElement = new FakeElement('INPUT')
    await press('split:1')
    expect(ids()).toContain('split:1')
  })
})
