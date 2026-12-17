import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  api: {
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})

type Store = typeof import('./store')
let s: Store

beforeEach(async () => {
  storage.clear()
  vi.resetModules()
  s = await import('./store')
})

describe('back and forward', () => {
  it('goes back to the previous file after browsing two files', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.select('/a/two.md')
    await s.navigateHistory(-1)
    expect(s.getApp().selected).toBe('/a/one.md')
    await s.navigateHistory(1)
    expect(s.getApp().selected).toBe('/a/two.md')
  })

  it('can go back from the first file to the root it was opened under', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    expect(s.getApp().history.index).toBe(1)
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/a')
  })

  it('keeps history across a root change and steps back into the earlier root', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    await s.setRoot('/b')
    s.select('/b/two.md')
    await s.navigateHistory(-1)
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/a')
    expect(s.getApp().selected).toBe('/a/one.md')
    await s.navigateHistory(1)
    await s.navigateHistory(1)
    expect(s.getApp().root).toBe('/b')
    expect(s.getApp().selected).toBe('/b/two.md')
    expect(s.getApp().history.entries).toHaveLength(4)
  })

  it('records folder clicks and reopens the folder when stepping back to it', async () => {
    await s.setRoot('/a')
    s.openDir('/a/docs')
    s.select('/a/docs/x/one.md')
    s.openDir('/a/docs')
    await s.navigateHistory(-1)
    expect(s.getApp().selected).toBe('/a/docs/x/one.md')
    expect(s.getApp().expanded).toContain('/a/docs/x')
    await s.navigateHistory(-1)
    expect(s.getApp().cursor).toBe('/a/docs')
    expect(s.getApp().expanded).toContain('/a/docs')
  })

  it('does not record the steps themselves', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.select('/a/two.md')
    await s.navigateHistory(-1)
    await s.navigateHistory(-1)
    expect(s.getApp().history.entries).toHaveLength(3)
  })

  it('starts each session with an empty history', async () => {
    storage.set('margin.state.v1', JSON.stringify({ root: '/a', history: { entries: ['/a/x'], index: 0 } }))
    vi.resetModules()
    s = await import('./store')
    expect(s.getApp().history.entries).toEqual([])
  })
})

describe('files panes', () => {
  it('gives a new pane its own root and makes it the active one', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    const id = s.addTreePane('/b')
    expect(id).toBe('tree:2')
    expect(s.getApp().activePane).toBe('tree:2')
    expect(s.getApp().root).toBe('/b')
    expect(s.getApp().selected).toBe('/a/one.md')
    expect(s.paneView(s.getApp(), 'tree').root).toBe('/a')
    expect(s.paneView(s.getApp(), 'tree:2').root).toBe('/b')
  })

  it('keeps expanded folders and history per pane', async () => {
    await s.setRoot('/a')
    s.openDir('/a/docs')
    s.addTreePane('/b')
    s.openDir('/b/src')
    expect(s.paneView(s.getApp(), 'tree').expanded).toEqual(['/a/docs'])
    expect(s.paneView(s.getApp(), 'tree:2').expanded).toEqual(['/b/src'])
    s.activatePane('tree')
    expect(s.getApp().root).toBe('/a')
    expect(s.getApp().expanded).toEqual(['/a/docs'])
    expect(s.getApp().history.entries.map((e) => e.root)).toEqual(['/a', '/a'])
  })

  it('keeps the global selection when the active pane changes', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.addTreePane('/b')
    s.activatePane('tree')
    expect(s.getApp().selected).toBe('/a/one.md')
  })

  it('removing the active pane returns to the first one and drops its state', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    s.removeTreePane('tree:2')
    expect(s.getApp().activePane).toBe('tree')
    expect(s.getApp().root).toBe('/a')
    expect(s.getApp().panes).toEqual({})
  })

  it('removing an inactive pane only drops its state', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    s.activatePane('tree')
    s.removeTreePane('tree:2')
    expect(s.getApp().root).toBe('/a')
    expect(Object.keys(s.getApp().panes)).toEqual([])
  })

  it('prunes stored panes that are not in the dock', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    s.activatePane('tree')
    s.pruneTreePanes(['tree'])
    expect(s.getApp().panes).toEqual({})
  })
})
