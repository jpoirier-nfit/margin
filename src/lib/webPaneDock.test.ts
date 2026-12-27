import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'
import type { WebBookmark } from './webBookmarks'

vi.mock('./api', () => ({ api: {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

let d: typeof import('./dock')

interface FakePanel {
  id: string
  params?: Record<string, unknown>
  options: Record<string, unknown>
  api: { setActive: () => void; setSize: () => void; setConstraints: () => void }
}

/** Just enough of dockview for the layout functions: panels in order, an active one, add, remove, restore. */
function fakeApi() {
  const add = (o: { id: string; params?: Record<string, unknown>; inactive?: boolean }) => {
    const panel: FakePanel = { id: o.id, params: o.params, options: o, api: { setActive: () => (api.activePanel = panel), setSize: () => {}, setConstraints: () => {} } }
    api.panels.push(panel)
    if (!o.inactive) api.activePanel = panel
    return panel
  }
  const api = {
    panels: [] as FakePanel[],
    activePanel: undefined as FakePanel | undefined,
    addPanel: add,
    getPanel: (id: string) => api.panels.find((p) => p.id === id),
    removePanel: (p: FakePanel) => void api.panels.splice(api.panels.indexOf(p), 1),
    clear: () => void (api.panels = []),
    fromJSON: (layout: { panels: Record<string, { params?: Record<string, unknown> }> }) => {
      api.panels = []
      for (const [id, p] of Object.entries(layout.panels)) add({ id, params: p.params })
    },
    onDidRemovePanel: () => ({ dispose: () => {} }),
  }
  return api
}

const B1: WebBookmark = { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true }
const B2: WebBookmark = { id: 'b2', name: 'Docs', url: 'http://localhost:3000/', locked: false }

/** A saved layout: Files and Preview, then the given panes in one group. */
function saved(extra: Record<string, { component: string; params?: Record<string, unknown> }>) {
  const views = Object.keys(extra)
  const panels: Record<string, unknown> = {
    tree: { id: 'tree', contentComponent: 'tree' },
    viewer: { id: 'viewer', contentComponent: 'viewer' },
  }
  for (const [id, p] of Object.entries(extra)) panels[id] = { id, contentComponent: p.component, params: p.params }
  const leaf = (v: string[], id: string) => ({ type: 'leaf', data: { views: v, id }, size: 100 })
  const data = [leaf(['tree'], '1'), leaf(['viewer'], '2'), ...(views.length ? [leaf(views, '3')] : [])]
  return JSON.stringify({ grid: { root: { type: 'branch', data } }, panels })
}

const ids = (api: ReturnType<typeof fakeApi>) => api.panels.map((p) => p.id)

beforeEach(async () => {
  vi.resetModules()
  d = await import('./dock')
})

describe('restoreLayout', () => {
  it('brings back web panes with their bookmark ids, including one whose bookmark is gone', () => {
    const api = fakeApi()
    d.restoreLayout(api as unknown as DockviewApi, () => saved({ 'web:1': { component: 'web', params: { bookmark: 'b1' } }, 'web:4': { component: 'web', params: { bookmark: 'gone' } } }), [], [B1, B2])
    expect(ids(api)).toEqual(['tree', 'viewer', 'web:1', 'web:4'])
    expect(api.getPanel('web:4')?.params).toEqual({ bookmark: 'gone' })
  })

  it('keeps the first MAX_WEB_PANES web panes', async () => {
    const { MAX_WEB_PANES } = await import('./panes')
    const many = Object.fromEntries(Array.from({ length: MAX_WEB_PANES + 2 }, (_, i) => [`web:${i + 1}`, { component: 'web', params: { bookmark: 'b1' } }]))
    const api = fakeApi()
    d.restoreLayout(api as unknown as DockviewApi, () => saved(many), [], [B1, B2])
    expect(ids(api).filter((id) => id.startsWith('web:'))).toEqual(Array.from({ length: MAX_WEB_PANES }, (_, i) => `web:${i + 1}`))
  })

  it('keeps locked panes first and names the locked ones it could not keep', async () => {
    const { MAX_WEB_PANES } = await import('./panes')
    const unlocked = Array.from({ length: MAX_WEB_PANES }, (_, i) => [`web:${i + 1}`, { component: 'web', params: { bookmark: 'b2' } }])
    const locked = [9, 10].map((n) => [`web:${n}`, { component: 'web', params: { bookmark: 'b1' } }])
    const api = fakeApi()
    expect(d.restoreLayout(api as unknown as DockviewApi, () => saved(Object.fromEntries([...unlocked, ...locked])), [], [B1, B2])).toEqual([])
    expect(ids(api).filter((id) => id.startsWith('web:'))).toEqual(['web:1', 'web:2', 'web:3', 'web:4', 'web:9', 'web:10'])
    const allLocked = Array.from({ length: MAX_WEB_PANES + 1 }, (_, i) => [`web:${i + 1}`, { component: 'web', params: { bookmark: 'b1' } }])
    const api2 = fakeApi()
    const lost = d.restoreLayout(api2 as unknown as DockviewApi, () => saved(Object.fromEntries(allLocked)), [], [B1, B2])
    expect(lost).toEqual(['Dashboard'])
    expect(d.lostLockedNotice(lost)).toMatch(/these locked ones were not restored: Dashboard/)
    expect(d.lostLockedNotice([])).toBeNull()
  })

  it('falls back to the default layout when the saved one is broken or unreadable', () => {
    for (const read of [() => saved({ 'web:1': { component: 'browser' } }), () => '{nope', () => { throw new Error('denied') }]) {
      const api = fakeApi()
      d.restoreLayout(api as unknown as DockviewApi, read, [], [B1, B2])
      expect(ids(api)).toEqual(['tree', 'viewer', 'recent', 'git', 'changes'])
    }
  })

  it('keeps Files and Preview hidden when the saved layout has neither', () => {
    const leaf = { type: 'leaf', data: { views: ['recent'], id: '1' }, size: 100 }
    const layout = JSON.stringify({ grid: { root: { type: 'branch', data: [leaf] } }, panels: { recent: { id: 'recent', contentComponent: 'recent' } } })
    const api = fakeApi()
    d.restoreLayout(api as unknown as DockviewApi, () => layout, [], [])
    expect(ids(api)).toEqual(['recent'])
  })

  it('still caps split panes', () => {
    const api = fakeApi()
    const splits = Object.fromEntries([1, 2, 3, 4].map((i) => [`split:${i}`, { component: 'split', params: { path: `/a/${i}` } }]))
    d.restoreLayout(api as unknown as DockviewApi, () => saved(splits), [], [B1, B2])
    expect(ids(api)).toEqual(['tree', 'viewer', 'split:1', 'split:2', 'split:3'])
  })
})

describe('with web panes turned off', () => {
  const data: Record<string, string> = {}
  const bookmarks = [B1, B2]
  /** Loads the modules again, as a restart does; only what was saved carries over. */
  const restart = async () => {
    vi.resetModules()
    d = await import('./dock')
    return import('./settingsStore')
  }
  beforeEach(() => {
    for (const k of Object.keys(data)) delete data[k]
    vi.stubGlobal('localStorage', { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) })
  })
  afterEach(() => void vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined }))

  it('closes every open web pane, locked or not, and leaves the other panes', async () => {
    await restart()
    const api = fakeApi()
    for (const id of ['tree', 'viewer', 'split:1']) api.addPanel({ id })
    d.setDock(api as unknown as DockviewApi)
    d.openWebPane('b1', bookmarks)
    d.openWebPane('b2', bookmarks)
    expect(ids(api)).toEqual(['tree', 'viewer', 'split:1', 'web:1', 'web:2'])
    d.closeWebPanes()
    expect(ids(api)).toEqual(['tree', 'viewer', 'split:1'])
  })

  it('opens nothing, also after a restart, until it is on again', async () => {
    let store = await restart()
    store.setWebBookmarks(bookmarks)
    store.setWebPanes(false)
    for (const again of [false, true]) {
      if (again) store = await restart()
      const api = fakeApi()
      api.addPanel({ id: 'viewer' })
      d.setDock(api as unknown as DockviewApi)
      expect(store.getSettings().webPanes).toBe(false)
      expect(d.openWebPane('b1', store.getSettings().webBookmarks)).toBe('off')
      expect(ids(api)).toEqual(['viewer'])
    }
    store.setWebPanes(true)
    expect(store.getSettings().webBookmarks).toEqual(bookmarks)
    expect(d.openWebPane('b1', store.getSettings().webBookmarks)).toBe('opened')
  })

  it('a restart drops web panes still in the saved layout and keeps the rest of it', async () => {
    ;(await restart()).setWebPanes(false)
    await restart()
    const api = fakeApi()
    const lost = d.restoreLayout(api as unknown as DockviewApi, () => saved({ 'web:1': { component: 'web', params: { bookmark: 'b1' } } }), [], bookmarks)
    expect(ids(api)).toEqual(['tree', 'viewer'])
    expect(lost).toEqual([])
  })
})

describe('openWebPane', () => {
  let api: ReturnType<typeof fakeApi>
  beforeEach(() => {
    api = fakeApi()
    for (const id of ['tree', 'viewer']) api.addPanel({ id })
    d.setDock(api as unknown as DockviewApi)
  })

  it('opens a pane named for the bookmark beside the preview', () => {
    expect(d.openWebPane('b1', [B1, B2])).toBe('opened')
    const p = api.getPanel('web:1')!
    expect(p.options).toMatchObject({ component: 'web', title: 'Dashboard', params: { bookmark: 'b1' }, position: { referencePanel: 'viewer', direction: 'right' } })
    expect(api.activePanel).toBe(p)
  })

  it('shows the pane already open at that address instead of opening another', () => {
    d.openWebPane('b1', [B1, B2])
    api.getPanel('viewer')!.api.setActive()
    // Another bookmark with the same address focuses the same pane.
    expect(d.openWebPane('b3', [B1, { ...B1, id: 'b3', name: 'Same' }])).toBe('shown')
    expect(ids(api).filter((id) => id.startsWith('web:'))).toEqual(['web:1'])
    expect(api.activePanel?.id).toBe('web:1')
  })

  it('opens nothing for a removed bookmark, a refused address or past the cap', async () => {
    const { MAX_WEB_PANES } = await import('./panes')
    expect(d.openWebPane('b9', [B1])).toBe('unknown')
    expect(d.openWebPane('b1', [{ ...B1, url: 'https://example.com/' }])).toBe('refused')
    const many = Array.from({ length: MAX_WEB_PANES + 1 }, (_, i) => ({ ...B2, id: `b${i + 10}`, url: `http://localhost:${i + 1}/` }))
    for (const b of many.slice(0, MAX_WEB_PANES)) expect(d.openWebPane(b.id, many)).toBe('opened')
    expect(d.openWebPane(many[MAX_WEB_PANES].id, many)).toBe('full')
    expect(ids(api).filter((id) => id.startsWith('web:'))).toHaveLength(MAX_WEB_PANES)
  })

  it('Reset layout keeps the locked web panes and drops the others', () => {
    d.openWebPane('b1', [B1, B2])
    d.openWebPane('b2', [B1, B2])
    d.resetLayout(api as unknown as DockviewApi, [B1, B2])
    expect(ids(api)).toEqual(['tree', 'viewer', 'recent', 'git', 'changes', 'web:1'])
    expect(api.getPanel('web:1')?.params).toEqual({ bookmark: 'b1' })
    expect(api.activePanel?.id).toBe('recent')
  })
})
