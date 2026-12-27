import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

const gone = vi.hoisted(() => new Set<string>())
vi.mock('./api', () => ({
  api: {
    stat: async (p: string) => {
      if (gone.has(p)) throw new Error('missing')
      return { size: 1 }
    },
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.mock('./theme', () => ({}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }))

interface FakeItem {
  label: string
  id?: string
  accelerator?: string
  action?: () => void
  text: () => Promise<string>
}
const native = vi.hoisted(() => ({ menus: [] as { list: unknown[] }[], set: 0 }))
vi.mock('@tauri-apps/api/menu', () => ({
  MenuItem: { new: async (o: { text: string }) => ({ ...o, label: o.text, text: async () => o.text }) },
  Menu: {
    default: async () => ({
      items: async () =>
        native.menus.map((m) => ({
          items: async () => [...m.list],
          remove: async (x: unknown) => void m.list.splice(m.list.indexOf(x), 1),
          insert: async (x: unknown, at: number) => void m.list.splice(at, 0, x),
        })),
      setAsAppMenu: async () => void native.set++,
    }),
  },
}))

class FakeElement {
  isContentEditable = false
  constructor(public tagName: string, private inWebPane = false) {}
  closest(selector: string) {
    return selector === '[data-web-pane]' && this.inWebPane ? this : null
  }
}
vi.stubGlobal('HTMLElement', FakeElement)
const doc = { activeElement: null as FakeElement | null }
vi.stubGlobal('document', doc)
const storage = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) })

interface FakePanel {
  id: string
  params?: Record<string, unknown>
  position?: unknown
}
let panels: FakePanel[]
let s: typeof import('./store')
let r: typeof import('./reopenTab')
let split: typeof import('./tabSplit')
let menu: typeof import('./closeTab')
let clock = 1_000_000

const f = (n: string) => `/a/${n}.md`
const paths = () => s.getApp().tabs.tabs.map((t) => t.path)
const splits = () => panels.filter((p) => p.id.startsWith('split:'))
const openAll = (...names: string[]) => names.forEach((n) => s.openFile(f(n), true))
/** The owner clicks the x of the split pane showing `path`. */
const closeSplit = (path: string) => {
  const panel = panels.find((p) => p.params?.path === path)!
  r.closeSplitByOwner(panel.params, () => void panels.splice(panels.indexOf(panel), 1))
}

beforeEach(async () => {
  gone.clear()
  storage.clear()
  doc.activeElement = null
  clock += 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  vi.resetModules()
  s = await import('./store')
  r = await import('./reopenTab')
  split = await import('./tabSplit')
  menu = await import('./closeTab')
  panels = [{ id: 'viewer' }]
  const dock = {
    panels,
    getPanel: (id: string) => panels.find((p) => p.id === id),
    addPanel: (o: FakePanel) => void panels.push({ ...o, api: { setActive: () => undefined } } as FakePanel),
  }
  ;(await import('./dock')).setDock(dock as unknown as DockviewApi)
  await s.setRoot('/a')
})

describe('reopening closed file tabs', () => {
  it('goes back through several, newest first, each in its old place and in front', async () => {
    openAll('one', 'two', 'three')
    await s.closeFileTab(f('one'))
    await s.closeFileTab(f('three'))
    await r.reopenClosedTab()
    expect(paths()).toEqual([f('two'), f('three')])
    expect(s.getApp().selected).toBe(f('three'))
    await r.reopenClosedTab()
    expect(paths()).toEqual([f('one'), f('two'), f('three')])
    expect(s.getApp().selected).toBe(f('one'))
    await r.reopenClosedTab()
    expect(paths()).toHaveLength(3)
  })

  it('brings back what Close others and Close all closed, in the old order', async () => {
    openAll('one', 'two', 'three', 'four')
    s.closeOtherTabs(f('three'))
    for (let i = 0; i < 3; i++) await r.reopenClosedTab()
    expect(paths()).toEqual(['one', 'two', 'three', 'four'].map(f))
    s.closeAllTabs()
    await Promise.all([1, 2, 3, 4].map(() => r.reopenClosedTab()))
    expect(paths()).toEqual(['one', 'two', 'three', 'four'].map(f))
  })

  it('keeps a pinned file pinned', async () => {
    openAll('one', 'two')
    s.pin(f('one'))
    await s.closeFileTab(f('one'))
    await r.reopenClosedTab()
    expect(paths()).toEqual([f('one'), f('two')])
    expect(s.getApp().pinned).toEqual([f('one')])
  })

  it('reopens a preview tab as one that stays', async () => {
    s.select(f('one'))
    await s.closeFileTab(f('one'))
    await r.reopenClosedTab()
    expect(s.getApp().tabs.tabs).toEqual([{ path: f('one'), permanent: true }])
  })

  it('passes over a deleted file and one that is open again', async () => {
    openAll('one', 'two', 'three')
    for (const n of ['one', 'two', 'three']) await s.closeFileTab(f(n))
    gone.add(f('three'))
    s.openFile(f('two'), true)
    await r.reopenClosedTab()
    expect(paths()).toEqual([f('one'), f('two')])
  })

  it('follows a rename made after the close', async () => {
    openAll('one')
    await s.closeFileTab(f('one'))
    s.followMoves([[f('one'), f('renamed')]])
    await r.reopenClosedTab()
    expect(paths()).toEqual([f('renamed')])
  })

  it('reopens only tabs of the root that is open', async () => {
    openAll('one')
    await s.closeFileTab(f('one'))
    await s.setRoot('/b')
    await r.reopenClosedTab()
    expect(paths()).toEqual([])
    await s.setRoot('/a')
    await r.reopenClosedTab()
    expect(paths()).toEqual([f('one')])
  })

  it('keeps its place in line when the tab cap refuses it', async () => {
    openAll('one')
    await s.closeFileTab(f('one'))
    for (let i = 0; i < 20; i++) {
      s.openFile(f(`d${i}`), true)
      s.setNoteDirty(f(`d${i}`), true)
    }
    await r.reopenClosedTab()
    expect(paths()).not.toContain(f('one'))
    expect(s.getApp().tabNotice).not.toBeNull()
    s.setNoteDirty(f('d0'), false)
    await r.reopenClosedTab()
    expect(paths()).toContain(f('one'))
  })
})

describe('reopening closed split panes', () => {
  it('puts a split back on the side it was opened on, in turn with file tabs', async () => {
    openAll('one', 'two')
    split.splitTab(f('one'), 'below')
    closeSplit(f('one'))
    await s.closeFileTab(f('two'))
    await r.reopenClosedTab()
    expect(paths()).toEqual([f('one'), f('two')])
    expect(splits()).toEqual([])
    await r.reopenClosedTab()
    expect(splits()).toHaveLength(1)
    expect(splits()[0]).toMatchObject({ params: { path: f('one'), owner: true }, position: { referencePanel: 'viewer', direction: 'below' } })
  })

  it('keeps its place in line while the most split panes are open', async () => {
    split.splitTab(f('one'), 'right')
    closeSplit(f('one'))
    for (const n of ['x', 'y', 'z']) split.splitTab(f(n), 'right')
    await r.reopenClosedTab()
    expect(splits()).toHaveLength(3)
    expect(s.getApp().tabNotice).toContain('at most 3 split panes')
    panels.pop()
    await r.reopenClosedTab()
    expect(splits().map((p) => p.params?.path)).toContain(f('one'))
  })
})

describe('the key and the menu item', () => {
  const press = async (over: Partial<KeyboardEvent> = {}) => {
    const { onGlobalKey } = await import('../ToolbarExtras')
    const preventDefault = vi.fn()
    onGlobalKey({ key: 'T', metaKey: true, shiftKey: true, ctrlKey: false, altKey: false, ...over, preventDefault } as unknown as KeyboardEvent)
    await r.reopenSettled()
    return preventDefault.mock.calls.length
  }

  it('Cmd-Shift-T reopens, and plain Cmd-T does not', async () => {
    openAll('one')
    await s.closeFileTab(f('one'))
    expect(await press({ key: 't', shiftKey: false })).toBe(0)
    expect(paths()).toEqual([])
    expect(await press()).toBe(1)
    expect(paths()).toEqual([f('one')])
  })

  it('does nothing while typing or while a web pane has focus', async () => {
    openAll('one')
    await s.closeFileTab(f('one'))
    for (const el of [new FakeElement('INPUT'), new FakeElement('IFRAME', true)]) {
      doc.activeElement = el
      await press()
      expect(paths()).toEqual([])
    }
  })

  it('sits once in the menu, right under Close Tab, and counts one press seen twice as one', async () => {
    const item = (label: string): FakeItem => ({ label, text: async () => label })
    native.menus = [{ list: [item('Close Window'), item('Undo')] }, { list: [item('Minimize'), item('Close Window')] }]
    await menu.bindCloseTabToMenu({ Undo: { id: 'edit-undo', text: 'My Undo', accelerator: 'CmdOrCtrl+Z', action: () => {} } })
    const [file, win] = native.menus.map((m) => m.list as FakeItem[])
    expect(file.map((x) => x.label)).toEqual(['Close Tab', 'Reopen Closed Tab', 'My Undo'])
    expect(win.map((x) => x.label)).toEqual(['Minimize', 'Close Tab'])
    expect(file[1].accelerator).toBe('CmdOrCtrl+Shift+T')
    expect(native.set).toBe(1)

    openAll('one', 'two')
    await s.closeFileTab(f('one'))
    await s.closeFileTab(f('two'))
    file[1].action!()
    await press()
    expect(paths()).toEqual([f('two')])
    clock += 1000
    file[1].action!()
    await r.reopenSettled()
    expect(paths()).toEqual([f('one'), f('two')])
  })
})
