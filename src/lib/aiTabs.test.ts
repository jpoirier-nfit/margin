import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})

type Store = typeof import('./store')
let s: Store
let b: typeof import('./bridge')
let p: typeof import('./presence')

const T0 = Date.UTC(2026, 11, 18, 12, 0, 0)
const AI = '/a/ai.md'
const USER = '/a/user.md'

async function load() {
  vi.resetModules()
  s = await import('./store')
  b = await import('./bridge')
  p = await import('./presence')
}

/** The AI made its last bridge call `secsAgo` seconds before now. */
function lastCall(secsAgo: number) {
  p.noteActivity({ lastCall: 'margin_open_file', lastAtMs: T0 - secsAgo * 1000, calls: 1, activeSecs: 60, connectedSecs: 300 })
}

const tab = (path: string) => s.getApp().tabs.tabs.find((t) => t.path === path)

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  storage.clear()
  await load()
  await s.setRoot('/a')
})
afterEach(() => vi.useRealTimers())

describe('the AI-opened mark', () => {
  it('is set by the bridge open and focus path only', () => {
    s.openFile('/a/click.md')
    s.openFile('/a/double.md', true)
    s.select('/a/selected.md')
    b.openFromBridge(AI)
    expect(s.getApp().tabs.tabs.filter((t) => t.source === 'claude').map((t) => t.path)).toEqual([AI])
  })

  it('is not put on a tab the owner opened when the bridge shows the same file', () => {
    s.openFile(USER, true)
    b.openFromBridge(USER)
    expect(tab(USER)).toEqual({ path: USER, permanent: true })
  })

  it('clears when the owner pins the tab, and the tab then closes like any other', async () => {
    b.openFromBridge(AI)
    s.pin(AI)
    expect(tab(AI)).toEqual({ path: AI, permanent: true })
    lastCall(1)
    await s.closeFileTab(AI)
    expect(tab(AI)).toBeUndefined()
  })
})

describe('closing a tab the AI opened', () => {
  beforeEach(() => {
    s.openFile(USER, true)
    b.openFromBridge(AI)
  })

  it('hides it into a chip while the AI is active, keeping it and switching to another tab', async () => {
    lastCall(59)
    await s.closeFileTab(AI)
    expect(tab(AI)).toEqual({ path: AI, permanent: true, source: 'claude', hidden: true })
    expect(s.getApp().tabs.active).toBe(USER)
    expect(s.getApp().selected).toBe(USER)
  })

  it('closes it once the AI has been idle past the active window', async () => {
    lastCall(60)
    await s.closeFileTab(AI)
    expect(tab(AI)).toBeUndefined()
  })

  it('closes it when the AI never called this session', async () => {
    await s.closeFileTab(AI)
    expect(tab(AI)).toBeUndefined()
  })

  it('never hides a tab the owner opened', async () => {
    lastCall(0)
    await s.closeFileTab(USER)
    expect(tab(USER)).toBeUndefined()
  })

  it('a chip restores the tab and makes it active', async () => {
    lastCall(0)
    await s.closeFileTab(AI)
    s.restoreTab(AI)
    expect(tab(AI)).toEqual({ path: AI, permanent: true, source: 'claude' })
    expect(s.getApp().tabs.active).toBe(AI)
  })

  it('the AI showing the file again brings the tab back', async () => {
    lastCall(0)
    await s.closeFileTab(AI)
    b.openFromBridge(AI)
    expect(tab(AI)?.hidden).toBeUndefined()
    expect(s.getApp().tabs.active).toBe(AI)
  })

  it('a hidden tab closes from its chip once the AI is idle, and not while it is active', async () => {
    lastCall(0)
    await s.closeFileTab(AI)
    await s.closeFileTab(AI)
    expect(tab(AI)?.hidden).toBe(true)
    vi.setSystemTime(T0 + 61_000)
    await s.closeFileTab(AI)
    expect(tab(AI)).toBeUndefined()
  })

  it('close others and close all still leave hidden tabs alone', async () => {
    lastCall(0)
    await s.closeFileTab(AI)
    s.closeAllTabs()
    expect(tab(AI)?.hidden).toBe(true)
  })

  it('a hidden tab is saved hidden and comes back as a chip after a restart, not as the active tab', async () => {
    lastCall(0)
    s.openFile(AI)
    await s.closeFileTab(AI)
    const saved = JSON.parse(storage.get('margin.state.v1') ?? '{}')
    expect(saved.tabsByRoot['/a'].tabs).toContainEqual({ path: AI, permanent: true, source: 'claude', hidden: true })
    await load()
    expect(tab(AI)).toEqual({ path: AI, permanent: true, source: 'claude', hidden: true })
    expect(s.getApp().tabs.active).toBe(USER)
    s.restoreTab(AI)
    expect(tab(AI)?.hidden).toBeUndefined()
  })
})
