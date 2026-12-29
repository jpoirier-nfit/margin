import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

// There is no DOM here: a component is called as a function, its state and refs kept in `slots` between calls and its
// effects recorded, to run by hand.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, effects: [] as { run: () => void; deps: unknown[] }[] }))
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const slot = (init: unknown) => {
    const i = hooks.at++
    if (!(i in hooks.slots)) hooks.slots[i] = init
    return i
  }
  const effect = (run: () => void, deps: unknown[] = []) => void hooks.effects.push({ run, deps })
  const own = {
    useState: (init: unknown) => {
      const i = slot(init)
      return [hooks.slots[i], (v: unknown) => void (hooks.slots[i] = typeof v === 'function' ? v(hooks.slots[i]) : v)]
    },
    useRef: (init: unknown) => hooks.slots[slot({ current: init })],
    useEffect: effect,
    useLayoutEffect: effect,
    useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
  }
  return { ...react, ...own, default: { ...react, ...own } }
})
const invoked = vi.hoisted(() => [] as string[])
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (cmd: string) => void invoked.push(cmd) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }))
vi.mock('./lib/api', () => ({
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
const storage = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) })
const sound = vi.fn()
vi.stubGlobal('Audio', sound)

let s: typeof import('./lib/store')
let b: typeof import('./lib/bridge')
let d: typeof import('./lib/dock')
let w: typeof import('./lib/waiting')
let p: typeof import('./lib/presence')
let ui: typeof import('./WaitingMenu')
let menus: typeof import('./ViewMenus')

const NOTE = '/a/plan.md'
const ONE = '/a/src/one.ts'
const TWO = '/a/src/two.ts'
const T0 = new Date(2026, 11, 29, 9, 5).getTime()
const MINUTE = 60_000

interface Panel { id: string; params?: Record<string, unknown>; api: { isVisible: boolean; setActive: () => void; setSize: () => void } }
function fakeDock() {
  const dock = {
    panels: [] as Panel[],
    active: '',
    getPanel: (id: string) => dock.panels.find((x) => x.id === id),
    addPanel: (o: { id: string; params?: Record<string, unknown>; inactive?: boolean }) => {
      dock.panels.push({ id: o.id, params: o.params, api: { isVisible: true, setActive: () => (dock.active = o.id), setSize: () => undefined } })
      if (!o.inactive) dock.active = o.id
    },
    removePanel: (x: Panel) => void dock.panels.splice(dock.panels.indexOf(x), 1),
  }
  for (const id of ['tree', 'recent', 'viewer']) dock.addPanel({ id })
  return dock
}
let dock: ReturnType<typeof fakeDock>

const open = (path: string, action: 'open' | 'diff' = 'open') => b.handleDisplay({ action, path, repo: '/a' })
const paths = () => w.getWaiting().map((x) => x.path)

type Props = Record<string, unknown> & { children?: ReactNode }
function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Props>(node)) return []
  return [node, ...elements(node.props.children)]
}

const focused: string[] = []
const inPanel = {}
/** Draws the button and its list; null when there is none. */
function draw() {
  hooks.at = 0
  hooks.effects = []
  const menu = ui.WaitingMenu()
  if (!menu) return null
  const all = elements(menus.DropMenu(menu.props))
  const button = all.find((e) => e.type === 'button')!.props
  ;(button.ref as { current: unknown }).current = {
    focus: () => focused.push('button'), contains: () => false, getBoundingClientRect: () => ({ left: 0, bottom: 0 }),
  }
  const panel = all.find((e) => e.props.className === 'menu-list view-menu')?.props
  if (panel) (panel.ref as { current: unknown }).current = {
    style: {}, focus: () => focused.push('panel'), contains: (t: unknown) => t === inPanel,
    getBoundingClientRect: () => ({ right: 0, bottom: 0, width: 0, height: 0 }),
    querySelector: (q: string) => (q.startsWith('[data-nav') ? { focus: () => focused.push(q) } : null),
  }
  const list = all.find((e) => e.type === menus.MenuPanel)?.props as unknown as Parameters<typeof menus.MenuPanel>[0] | undefined
  return { button, panel, list }
}
const press = (key: string) =>
  (draw()!.panel!.onKeyDown as (e: unknown) => void)({ key, preventDefault: () => undefined, stopPropagation: () => undefined })
const click = () => (draw()!.button.onClick as () => void)()
const rows = () => draw()!.list!.entries.map((e) => (e.kind === 'item' ? [e.label, e.tag, e.title] : []))
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

let onWindow: Map<string, (e: unknown) => void>
let now = T0

async function load() {
  vi.resetModules()
  s = await import('./lib/store')
  b = await import('./lib/bridge')
  d = await import('./lib/dock')
  w = await import('./lib/waiting')
  p = await import('./lib/presence')
  menus = await import('./ViewMenus')
  ui = await import('./WaitingMenu')
  dock = fakeDock()
  d.setDock(dock as unknown as DockviewApi)
}

beforeEach(async () => {
  hooks.slots = []
  focused.length = 0
  storage.clear()
  onWindow = new Map()
  vi.stubGlobal('window', { innerWidth: 800, innerHeight: 600, addEventListener: (n: string, f: (e: unknown) => void) => onWindow.set(n, f), removeEventListener: () => undefined })
  now = T0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  await load()
  await s.setRoot('/a')
  s.openFile(NOTE, true)
  s.setEditPath(NOTE)
})

/** ONE opened first, TWO a minute later. */
function two() {
  open(ONE)
  now += MINUTE
  open(TWO, 'diff')
}

describe('the "N waiting" button', () => {
  it('is absent at zero, and says 2 waiting after two background opens while the cursor stays in the note', () => {
    expect(draw()).toBeNull()
    invoked.length = 0
    two()
    const { button, panel } = draw()!
    expect(button.children).toBe('2 waiting')
    expect(button['aria-label']).toContain('2 waiting')
    expect(panel).toBeUndefined()
    const app = s.getApp()
    expect([app.selected, app.tabs.active, app.editPath, dock.active]).toEqual([NOTE, NOTE, NOTE, 'viewer'])
    hooks.effects.forEach((e) => e.run())
    expect(focused).toEqual([])
    expect([invoked, sound.mock.calls, app.tabNotice]).toEqual([[], [], null])
  })

  it('does not count files opened in front', () => {
    s.setEditPath(null)
    open(ONE)
    open(TWO)
    expect(draw()).toBeNull()
  })

  it('does not count the note itself, a file the tab cap refused, or a file on screen in a split pane', () => {
    open(NOTE)
    b.handleDisplay({ action: 'split', path: ONE, direction: 'right' })
    open(ONE)
    for (let i = 0; i < 19; i++) s.openFile(`/a/mine${i}.ts`, true)
    s.openFile(NOTE)
    s.closeAiTab(ONE)
    s.openFile('/a/last.ts', true)
    s.openFile(NOTE)
    open(TWO)
    expect(s.getApp().tabNotice).toContain('your tabs fill every place')
    expect(paths()).toEqual([])
  })
})

describe('the list', () => {
  it('shows the files newest first with their opening time', () => {
    two()
    click()
    expect(rows()).toEqual([['two.ts', time(T0 + MINUTE), TWO], ['one.ts', time(T0), ONE]])
  })

  it('has one entry for a file opened twice, on top with the later time', () => {
    two()
    now += MINUTE
    open(ONE)
    click()
    expect(rows()).toEqual([['one.ts', time(T0 + 2 * MINUTE), ONE], ['two.ts', time(T0 + MINUTE), TWO]])
  })

  it('a click on a file shows it, brings the preview to the front, closes the list and takes the file off', () => {
    two()
    dock.active = 'recent'
    click()
    draw()!.list!.onChoose!([1], false)
    expect([s.getApp().selected, dock.active]).toEqual([ONE, 'viewer'])
    expect(draw()!.list).toBeUndefined()
    expect(paths()).toEqual([TWO])
  })

  it('the arrow keys move in it and Return shows the file', () => {
    two()
    click()
    press('ArrowDown')
    expect(draw()!.list!.nav.index).toBe(1)
    press('ArrowUp')
    expect(draw()!.list!.nav.index).toBe(0)
    press('ArrowDown')
    press('Enter')
    expect(s.getApp().selected).toBe(ONE)
    expect(draw()!.list).toBeUndefined()
  })

  it('Return shows the highlighted file even when another one arrives while the list is open', () => {
    two()
    click()
    draw()
    hooks.effects.forEach((e) => e.run())
    expect(focused).toEqual(['[data-nav="0"]'])
    open('/a/src/three.ts')
    const entries = draw()!.list!.entries
    hooks.effects.filter((e) => e.deps[0] === entries).forEach((e) => e.run())
    expect(draw()!.list!.nav.index).toBe(1)
    press('Enter')
    expect(s.getApp().selected).toBe(TWO)
  })

  it('Escape closes it and nothing is shown or taken off', () => {
    two()
    click()
    expect(draw()!.list).toBeDefined()
    press('Escape')
    expect(draw()!.list).toBeUndefined()
    expect([s.getApp().selected, paths()]).toEqual([NOTE, [TWO, ONE]])
  })

  it('a click outside closes it; one inside does not', () => {
    two()
    click()
    draw()
    hooks.effects.forEach((e) => e.run())
    onWindow.get('mousedown')!({ target: inPanel })
    expect(draw()!.list).toBeDefined()
    onWindow.get('mousedown')!({ target: {} })
    expect(draw()!.list).toBeUndefined()
  })
})

describe('a file leaves the list', () => {
  beforeEach(two)

  it('when its tab is shown any other way', () => {
    s.select(ONE)
    expect(paths()).toEqual([TWO])
  })

  it('when the owner or the AI closes it', async () => {
    await s.closeFileTab(ONE)
    expect(paths()).toEqual([TWO])
    b.handleDisplay({ action: 'close', path: TWO })
    expect(draw()).toBeNull()
  })

  it('when the owner closes it while the AI is active, which only hides its tab', async () => {
    p.noteActivity({ lastCall: 'margin_open_file', lastAtMs: 1, ageMs: 0, calls: 1, activeSecs: 60, connectedSecs: 300 })
    await s.closeFileTab(ONE)
    expect(s.getApp().tabs.tabs.find((t) => t.path === ONE)?.hidden).toBe(true)
    expect(paths()).toEqual([TWO])
  })

  it('when a split pane shows it', () => {
    b.handleDisplay({ action: 'split', path: ONE, direction: 'right' })
    expect(paths()).toEqual([TWO])
  })

  it('but not when it is renamed, or while another folder is open', async () => {
    s.followMoves([[ONE, '/a/src/uno.ts']])
    expect(paths()).toEqual([TWO, '/a/src/uno.ts'])
    await s.setRoot('/b')
    expect(draw()).toBeNull()
    await s.setRoot('/a')
    expect(draw()!.button.children).toBe('2 waiting')
  })
})

it('keeps the list in memory only: a restart has the tabs and no waiting files', async () => {
  two()
  expect([...storage.values()].join()).not.toContain(String(T0))
  await load()
  expect(s.getApp().tabs.tabs.map((t) => t.path)).toEqual([NOTE, ONE, TWO])
  expect(w.getWaiting()).toEqual([])
})
