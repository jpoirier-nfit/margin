import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

// There is no DOM here: `render` calls the component itself, with hook state kept in `slots` between calls.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }))
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const slot = (init: unknown) => {
    const i = hooks.at++
    if (!(i in hooks.slots)) hooks.slots[i] = init
    return i
  }
  const own = {
    useState: (init: unknown) => {
      const i = slot(init)
      return [hooks.slots[i], (v: unknown) => void (hooks.slots[i] = v)]
    },
    useRef: (init: unknown) => hooks.slots[slot({ current: init })],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
  }
  return { ...react, ...own, default: { ...react, ...own } }
})
vi.mock('react-dom', () => ({ createPortal: () => null }))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
vi.mock('./lib/presence', async (orig) => ({ ...(await orig<typeof import('./lib/presence')>()), usePresence: () => ({ kind: 'none' }) }))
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
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.stubGlobal('document', { body: {} })

const { ViewerTabs } = await import('./ViewerTabs')
const { setDock } = await import('./lib/dock')
const { closeAllTabs, getApp, openFile, setRoot } = await import('./lib/store')

const ONE = '/a/one.ts'
const TWO = '/a/two.ts'
type Props = Record<string, unknown> & { children?: ReactNode }

function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Props>(node)) return []
  return [node, ...elements(node.props.children)]
}

/** The preview is 400 wide and 230 high, its tab strip the top 30. */
const strip = {
  closest: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 230, bottom: 230 }) }),
  getBoundingClientRect: () => ({ bottom: 30 }),
  children: [],
}

function render() {
  hooks.at = 0
  const all = elements(ViewerTabs())
  ;(all.find((e) => e.props.className === 'doc-tabs')!.props.ref as { current: unknown }).current = strip
  return (path: string) => all.find((e) => e.props['data-path'] === path)!.props as Record<string, (e: unknown) => void>
}

let panels: { id: string; params?: Record<string, unknown> }[]
const splits = () => panels.filter((p) => p.id.startsWith('split:')).map((p) => p.params?.path)
const tabs = () => getApp().tabs.tabs.map((t) => t.path)

const view = new EventTarget()
const doc = Object.assign(new EventTarget(), { defaultView: view })
const pointer = (over: object = {}) => ({
  button: 0, buttons: 1, pointerId: 1, clientX: 50, clientY: 15, altKey: false,
  target: { closest: () => null }, currentTarget: { setPointerCapture: () => undefined, ownerDocument: doc }, ...over,
})

/** Drags the tab of `path` to `to` and lets go there. */
function drag(path: string, to: object) {
  render()(path).onPointerDown(pointer())
  render()(path).onPointerMove(pointer(to))
  render()(path).onPointerUp(pointer({ ...to, buttons: 0 }))
}

beforeEach(async () => {
  hooks.slots = []
  panels = [{ id: 'viewer' }]
  setDock({
    panels,
    getPanel: (id: string) => panels.find((p) => p.id === id),
    addPanel: (o: { id: string }) => void panels.push(o),
  } as unknown as DockviewApi)
  await setRoot('/a')
  closeAllTabs()
  openFile(ONE, true)
  openFile(TWO, true)
})

describe('text under a dragged file tab', () => {
  /** Whether the browser may start selecting text now. */
  const selects = () => doc.dispatchEvent(new Event('selectstart', { cancelable: true }))

  it('is not selected from the press to the drop, and can be again after it', () => {
    expect(selects()).toBe(true)
    render()(TWO).onPointerDown(pointer())
    expect(selects()).toBe(false)
    render()(TWO).onPointerMove(pointer({ clientX: 380, clientY: 100 }))
    expect(selects()).toBe(false)
    view.dispatchEvent(new Event('pointerup'))
    expect(selects()).toBe(true)
  })

  it.each(['pointerup', 'pointercancel', 'blur'])('can be selected again after %s anywhere in the window', (end) => {
    render()(TWO).onPointerDown(pointer())
    view.dispatchEvent(new Event(end))
    expect(selects()).toBe(true)
  })

  it('is left alone by a right click on a tab', () => {
    render()(TWO).onPointerDown(pointer({ button: 2 }))
    expect(selects()).toBe(true)
  })
})

describe('a file tab dragged onto the preview', () => {
  it('moves to the split: its tab leaves the strip', () => {
    drag(TWO, { clientX: 380, clientY: 100 })
    expect(splits()).toEqual([TWO])
    expect(tabs()).toEqual([ONE])
    expect(getApp().selected).toBe(ONE)
  })

  it('is copied with Option held at the drop: the tab stays', () => {
    drag(TWO, { clientX: 380, clientY: 100, altKey: true })
    expect(splits()).toEqual([TWO])
    expect(tabs()).toEqual([ONE, TWO])
  })

  it('stays put when dropped where nothing splits', () => {
    drag(TWO, { clientX: 50, clientY: 60 })
    expect(splits()).toEqual([])
    expect(tabs()).toEqual([ONE, TWO])
  })
})
