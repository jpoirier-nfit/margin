import { beforeEach, describe, expect, it, vi } from 'vitest'

const tauri = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  invoked: [] as string[],
  args: [] as unknown[],
  activity: null as unknown,
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, h: (e: { payload: unknown }) => void) => {
    tauri.handlers.set(name, h)
    return () => tauri.handlers.delete(name)
  },
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: unknown) => {
    tauri.invoked.push(cmd)
    tauri.args.push(args)
    return cmd === 'bridge_activity' ? tauri.activity : null
  },
}))
vi.mock('./api', () => ({
  api: {
    canonicalize: async (p: string) => p,
    stat: async () => ({ size: 1 }),
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
vi.stubGlobal('document', { querySelector: () => null })

const record = (calls: number, lastCall: string) => ({
  lastCall, lastAtMs: 1, ageMs: 0, calls, activeSecs: 60, connectedSecs: 300,
})

beforeEach(() => {
  vi.resetModules()
  tauri.handlers.clear()
  tauri.invoked = []
  tauri.args = []
})

describe('startBridge and the activity record', () => {
  it('reads the record once at start and then follows the bridge-activity event', async () => {
    tauri.activity = record(4, 'margin_get_state')
    const b = await import('./bridge')
    const p = await import('./presence')
    const stop = b.startBridge(() => () => {})
    await vi.waitFor(() => expect(p.getActivity()?.calls).toBe(4))
    expect(tauri.invoked).toContain('bridge_activity')
    tauri.handlers.get('bridge-activity')?.({ payload: record(5, 'margin_open_file') })
    expect(p.getActivity()?.lastCall).toBe('margin_open_file')
    stop()
    await vi.waitFor(() => expect(tauri.handlers.has('bridge-activity')).toBe(false))
  })
})

describe('startBridge and the pane tools', () => {
  it('answers a bridge-pane request for a file that is not an AI split pane with the pane closed, and stops listening', async () => {
    const b = await import('./bridge')
    const store = await import('./store')
    await store.setRoot('/r')
    expect(store.getApp().root).toBe('/r')
    store.openFile('/r/mine.ts', true)
    const panes = await import('./paneControlStore')
    panes.paneLoaded('/r/mine.ts', 'x', 1, false, false)
    const stop = b.startBridge(() => () => {})
    await vi.waitFor(() => expect(tauri.handlers.has('bridge-pane')).toBe(true))
    const op = { op: 'highlight', id: 'h', line: 1, toLine: 1, startCol: null, endCol: null, colour: 'red', note: null }
    for (const path of ['/r/mine.ts', '/elsewhere/a.ts']) tauri.handlers.get('bridge-pane')?.({ payload: { id: 9, path, ops: [op], stopOnError: true } })
    await vi.waitFor(() => expect(tauri.invoked.filter((c) => c === 'bridge_pane_reply')).toHaveLength(2))
    const answers = tauri.args.filter((_, i) => tauri.invoked[i] === 'bridge_pane_reply')
    expect(answers).toEqual([{ id: 9, reply: { error: 'the pane is closed' } }, { id: 9, reply: { error: 'the pane is closed' } }])
    expect(panes.getPane('/r/mine.ts')?.highlights).toEqual([])
    const ready = () => tauri.args.filter((_, i) => tauri.invoked[i] === 'bridge_panes_ready')
    expect(ready()).toEqual([{ ready: true }])
    stop()
    await vi.waitFor(() => expect(tauri.handlers.has('bridge-pane')).toBe(false))
    expect(ready()).toEqual([{ ready: true }, { ready: false }])
  })

  it('tells the bridge the pane listener is gone when the page goes away', async () => {
    const page = new EventTarget()
    vi.stubGlobal('addEventListener', page.addEventListener.bind(page))
    vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page))
    const b = await import('./bridge')
    const stop = b.startBridge(() => () => {})
    const ready = () => tauri.args.filter((_, i) => tauri.invoked[i] === 'bridge_panes_ready')
    await vi.waitFor(() => expect(ready()).toEqual([{ ready: true }]))
    page.dispatchEvent(new Event('pagehide'))
    expect(ready()).toEqual([{ ready: true }, { ready: false }])
    stop()
    page.dispatchEvent(new Event('pagehide'))
    expect(ready()).toHaveLength(3)
    vi.unstubAllGlobals()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    vi.stubGlobal('document', { querySelector: () => null })
  })
})

describe('isAiPaneIn', () => {
  it('lets a bridge-pane request drive only a split pane in the dock that is under the open folder', async () => {
    const { isAiPaneIn } = await import('./bridge')
    const splits = new Set(['/r/a.ts', '/elsewhere/b.ts', '/rx/c.ts'])
    const may = isAiPaneIn('/r', splits)
    expect(['/r/a.ts', '/elsewhere/b.ts', '/rx/c.ts', '/r/d.ts'].map((p) => may(p))).toEqual([true, false, false, false])
    expect(isAiPaneIn(null, splits)('/r/a.ts')).toBe(false)
  })
})
