import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Every root the backend was asked to watch, which also records it as open (`register_root`'s rule). */
const watched = vi.hoisted(() => [] as string[])

vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async (root: string) => void watched.push(root),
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
  watched.length = 0
  storage.clear()
  vi.resetModules()
  s = await import('./store')
})

const rootOf = (pane: string) => s.paneView(s.getApp(), pane).root

describe('going up a level', () => {
  it('roots the pane at the parent folder and Back returns to where it was', async () => {
    await s.setRoot('/w/alex/dev/margin')
    await s.goUp('tree')
    expect(s.getApp().root).toBe('/w/alex/dev')
    expect(s.getApp().history.entries.map((e) => e.root)).toEqual(['/w/alex/dev/margin', '/w/alex/dev'])
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/w/alex/dev/margin')
    await s.navigateHistory(1)
    expect(s.getApp().root).toBe('/w/alex/dev')
  })

  it('registers the parent through the watcher, as Browse and Set as root do', async () => {
    await s.setRoot('/w/alex/dev')
    watched.length = 0
    await s.goUp('tree')
    expect(watched).toEqual(['/w/alex'])
  })

  it('does nothing at the disk root', async () => {
    await s.setRoot('/')
    const before = s.getApp().history
    watched.length = 0
    await s.goUp('tree')
    expect(s.getApp().root).toBe('/')
    expect(s.getApp().history).toBe(before)
    expect(watched).toEqual([])
  })

  it('stops at / after going up from a top-level folder', async () => {
    await s.setRoot('/w')
    await s.goUp('tree')
    await s.goUp('tree')
    expect(s.getApp().root).toBe('/')
    expect(s.getApp().history.entries.map((e) => e.root)).toEqual(['/w', '/'])
  })

  it('changes only the pane it was used in, even when another pane is active', async () => {
    await s.setRoot('/w/a/one')
    s.addTreePane('/w/b/two')
    expect(s.getApp().activePane).toBe('tree:2')
    await s.goUp('tree')
    expect(rootOf('tree')).toBe('/w/a')
    expect(rootOf('tree:2')).toBe('/w/b/two')
    expect(s.getApp().activePane).toBe('tree')
    expect(s.getApp().root).toBe('/w/a')
  })

  it('records the step in that pane own history, not the other pane', async () => {
    await s.setRoot('/w/a/one')
    s.addTreePane('/w/b/two')
    await s.goUp('tree:2')
    expect(s.paneView(s.getApp(), 'tree:2').history.entries.map((e) => e.root)).toEqual(['/w/b/two', '/w/b'])
    s.activatePane('tree')
    expect(s.getApp().history.entries.map((e) => e.root)).toEqual(['/w/a/one'])
  })
})

describe('a breadcrumb folder', () => {
  it('roots the pane at that ancestor and Back returns', async () => {
    await s.setRoot('/w/alex/dev/personal/margin')
    await s.setPaneRoot('tree', '/w/alex/dev')
    expect(s.getApp().root).toBe('/w/alex/dev')
    expect(watched[watched.length - 1]).toBe('/w/alex/dev')
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/w/alex/dev/personal/margin')
  })

  it('changes only the pane whose breadcrumb was clicked', async () => {
    await s.setRoot('/w/a/one')
    s.addTreePane('/w/b/two')
    await s.setPaneRoot('tree', '/w')
    expect(rootOf('tree')).toBe('/w')
    expect(rootOf('tree:2')).toBe('/w/b/two')
  })
})
