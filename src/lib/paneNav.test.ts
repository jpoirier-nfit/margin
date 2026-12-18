import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Every root the backend was asked to watch, which also records it as open (`register_root`'s rule). */
const watched = vi.hoisted(() => [] as string[])
const home = vi.hoisted(() => ({ path: '/w/alex', fail: false }))

vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async (root: string) => void watched.push(root),
    homeDir: async () => {
      if (home.fail) throw new Error('no home')
      return home.path
    },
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

let s: typeof import('./store')
let nav: typeof import('./paneNav')
let ops: typeof import('./fileOpsStore')
let homeMod: typeof import('./home')

beforeEach(async () => {
  watched.length = 0
  home.fail = false
  storage.clear()
  vi.resetModules()
  s = await import('./store')
  nav = await import('./paneNav')
  ops = await import('./fileOpsStore')
  homeMod = await import('./home')
})

const rootOf = (pane: string) => s.paneView(s.getApp(), pane).root
const roots = () => s.getApp().history.entries.map((e) => e.root)

describe('going up a level', () => {
  it('roots the pane at the parent folder and Back returns to where it was', async () => {
    await s.setRoot('/w/alex/dev/margin')
    await nav.goUp('tree')
    expect(s.getApp().root).toBe('/w/alex/dev')
    expect(roots()).toEqual(['/w/alex/dev/margin', '/w/alex/dev'])
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/w/alex/dev/margin')
    await s.navigateHistory(1)
    expect(s.getApp().root).toBe('/w/alex/dev')
  })

  it('registers the parent through the watcher, as Browse and Set as root do', async () => {
    await s.setRoot('/w/alex/dev/margin')
    watched.length = 0
    await nav.goUp('tree')
    expect(watched).toEqual(['/w/alex/dev'])
  })

  it('stops at the first folder below home: never roots at home', async () => {
    await s.setRoot('/w/alex/dev')
    const before = s.getApp().history
    watched.length = 0
    await nav.goUp('tree')
    expect(s.getApp().root).toBe('/w/alex/dev')
    expect(s.getApp().history).toBe(before)
    expect(watched).toEqual([])
  })

  it('outside home climbs to a volume but never to /Volumes or /', async () => {
    await s.setRoot('/Volumes/Backup/photos')
    await nav.goUp('tree')
    await nav.goUp('tree')
    expect(s.getApp().root).toBe('/Volumes/Backup')
    await s.setRoot('/opt')
    await nav.goUp('tree')
    expect(s.getApp().root).toBe('/opt')
  })

  it('two quick presses climb two levels', async () => {
    await s.setRoot('/w/alex/a/b/c')
    await Promise.all([nav.goUp('tree'), nav.goUp('tree')])
    expect(s.getApp().root).toBe('/w/alex/a')
    expect(roots()).toEqual(['/w/alex/a/b/c', '/w/alex/a/b', '/w/alex/a'])
  })

  it('changes only the pane it was used in, even when another pane is active', async () => {
    await s.setRoot('/w/alex/a/one')
    s.addTreePane('/w/alex/b/two')
    expect(s.getApp().activePane).toBe('tree:2')
    await nav.goUp('tree')
    expect(rootOf('tree')).toBe('/w/alex/a')
    expect(rootOf('tree:2')).toBe('/w/alex/b/two')
    expect(s.getApp().activePane).toBe('tree')
  })

  it('records the step in that pane own history, not the other pane', async () => {
    await s.setRoot('/w/alex/a/one')
    s.addTreePane('/w/alex/b/two')
    await nav.goUp('tree:2')
    expect(s.paneView(s.getApp(), 'tree:2').history.entries.map((e) => e.root)).toEqual(['/w/alex/b/two', '/w/alex/b'])
    s.activatePane('tree')
    expect(roots()).toEqual(['/w/alex/a/one'])
  })

  it('drops the pane selection and rename, which named items of the old root', async () => {
    await s.setRoot('/w/alex/dev/margin')
    ops.setSelection('tree', { paths: ['/w/alex/dev/margin/a.md'], anchor: '/w/alex/dev/margin/a.md' })
    ops.setSelection('tree:2', { paths: ['/w/alex/x.md'], anchor: '/w/alex/x.md' })
    ops.startRename('tree', '/w/alex/dev/margin/a.md')
    await nav.goUp('tree')
    expect(ops.selectionOf(ops.getFileOps(), 'tree').paths).toEqual([])
    expect(ops.getFileOps().renaming).toBeNull()
    expect(ops.selectionOf(ops.getFileOps(), 'tree:2').paths).toEqual(['/w/alex/x.md'])
  })

  it('goes nowhere while the home folder cannot be read', async () => {
    home.fail = true
    await s.setRoot('/w/alex/dev/margin')
    await nav.goUp('tree')
    expect(s.getApp().root).toBe('/w/alex/dev/margin')
    expect(await homeMod.homeDir()).toBe('')
  })
})

describe('a breadcrumb folder', () => {
  it('roots the pane at that ancestor and Back returns', async () => {
    await s.setRoot('/w/alex/dev/personal/margin')
    await nav.setPaneRoot('tree', '/w/alex/dev')
    expect(s.getApp().root).toBe('/w/alex/dev')
    expect(watched[watched.length - 1]).toBe('/w/alex/dev')
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/w/alex/dev/personal/margin')
  })

  it.each(['/w/alex', '/w', '/', '/Volumes'])('refuses %s: home, above it, the disk root and /Volumes', async (target) => {
    await s.setRoot('/w/alex/dev')
    await nav.setPaneRoot('tree', target)
    expect(s.getApp().root).toBe('/w/alex/dev')
  })

  it('changes only the pane whose breadcrumb was clicked', async () => {
    await s.setRoot('/w/alex/a/one')
    s.addTreePane('/w/alex/b/two')
    await nav.setPaneRoot('tree', '/w/alex/a')
    expect(rootOf('tree')).toBe('/w/alex/a')
    expect(rootOf('tree:2')).toBe('/w/alex/b/two')
  })
})

describe('the pane handlers', () => {
  class FakeElement {
    tagName = 'DIV'
    isContentEditable = false
  }
  const cmdUp = (target: unknown) => ({
    key: 'ArrowUp', metaKey: true, shiftKey: false, altKey: false, ctrlKey: false, target: target as EventTarget, preventDefault: vi.fn(),
  })
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('Cmd-Up in pane B while A is active roots B and focuses its tree', async () => {
    vi.stubGlobal('HTMLElement', FakeElement)
    await s.setRoot('/w/alex/b/two')
    s.addTreePane('/w/alex/a/one')
    const focus = vi.fn()
    nav.paneNav('tree', focus).onKeyDown(cmdUp(new FakeElement()))
    await settle()
    expect(rootOf('tree')).toBe('/w/alex/b')
    expect(rootOf('tree:2')).toBe('/w/alex/a/one')
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('Cmd-Up in a field of the pane does nothing', async () => {
    vi.stubGlobal('HTMLElement', FakeElement)
    await s.setRoot('/w/alex/b/two')
    const focus = vi.fn()
    nav.paneNav('tree', focus).onKeyDown(cmdUp(Object.assign(new FakeElement(), { tagName: 'INPUT' })))
    await settle()
    expect(rootOf('tree')).toBe('/w/alex/b/two')
    expect(focus).not.toHaveBeenCalled()
  })

  it('a crumb click in pane B while A is active roots B and focuses its tree', async () => {
    await s.setRoot('/w/alex/b/two/three')
    s.addTreePane('/w/alex/a/one')
    const focus = vi.fn()
    nav.paneNav('tree', focus).goTo('/w/alex/b')
    await settle()
    expect(rootOf('tree')).toBe('/w/alex/b')
    expect(rootOf('tree:2')).toBe('/w/alex/a/one')
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('the up button and the .. row focus the tree and go up', async () => {
    await s.setRoot('/w/alex/b/two')
    const focus = vi.fn()
    nav.paneNav('tree', focus).up()
    await settle()
    expect(rootOf('tree')).toBe('/w/alex/b')
    expect(focus).toHaveBeenCalledTimes(1)
  })
})
