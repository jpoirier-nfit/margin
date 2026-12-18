import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Activity } from './lib/presence'
import type { Tab } from './lib/tabs'

const world = vi.hoisted(() => ({
  tabs: [] as Tab[],
  active: null as string | null,
  activity: null as Activity | null,
}))

vi.mock('./lib/store', () => {
  const app = () => ({
    tabs: { tabs: world.tabs, active: world.active, recent: [] },
    pinned: [],
    dirtyNotes: [],
    tabNotice: null,
    editPath: null,
  })
  const noop = () => undefined
  return {
    useApp: app, getApp: app, closeAllTabs: noop, closeFileTab: noop, closeOtherTabs: noop, keepTab: noop, openFile: noop,
    reorderTab: noop, restoreTab: noop,
  }
})
vi.mock('./lib/presence', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lib/presence')>()
  return {
    ...real,
    useActivity: () => world.activity,
    usePresence: () => ({ ...real.presenceOf(world.activity, Date.now()), activity: world.activity }),
    aiActive: () => real.presenceOf(world.activity, Date.now()).kind === 'active',
  }
})

const { AiHiddenStrip, AiPresence } = await import('./AiPresence')
const { ViewerTabs } = await import('./ViewerTabs')

const T0 = Date.UTC(2026, 11, 18, 12, 0, 0)
const AI = '/a/ai-plan.md'
const USER = '/a/user-notes.md'
const callAt = (ms: number) => {
  world.activity = { lastCall: 'margin_open_file', lastAtMs: ms, calls: 3, activeSecs: 60, connectedSecs: 300 }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  world.tabs = [{ path: USER, permanent: true }, { path: AI, permanent: true, source: 'claude', hidden: true }]
  world.active = USER
  world.activity = null
})
afterEach(() => vi.useRealTimers())

describe('the toolbar indicator', () => {
  it.each([
    [null, 'AI not connected', null],
    [0, 'AI active', 'last command 0s ago'],
    [59, 'AI active', 'last command 59s ago'],
    [60, 'AI connected', 'last command 1m ago'],
    [300, 'AI idle', 'last command 5m ago'],
  ] as const)('%s s after the last call reads %s', (secs, label, ago) => {
    if (secs !== null) callAt(T0 - secs * 1000)
    const html = renderToStaticMarkup(<AiPresence />)
    expect(html).toContain(label)
    if (ago) expect(html).toContain(ago)
    else expect(html).not.toContain('last command')
  })
})

describe('hidden AI tabs', () => {
  it('are left out of the tab strip and shown as chips', () => {
    callAt(T0)
    const strip = renderToStaticMarkup(<ViewerTabs />)
    expect(strip).toContain(`data-path="${USER}"`)
    expect(strip).not.toContain(`data-path="${AI}"`)
    const chips = renderToStaticMarkup(<AiHiddenStrip />)
    expect(chips).toContain('aria-label="Hidden by the AI"')
    expect(chips).toContain('ai-plan.md')
  })

  it('get a close x on their chip only once the AI is no longer active', () => {
    callAt(T0)
    expect(renderToStaticMarkup(<AiHiddenStrip />)).not.toContain('Close ai-plan.md')
    vi.setSystemTime(T0 + 60_000)
    expect(renderToStaticMarkup(<AiHiddenStrip />)).toContain('Close ai-plan.md')
  })

  it('the strip is not drawn when nothing is hidden', () => {
    world.tabs = [{ path: USER, permanent: true }]
    expect(renderToStaticMarkup(<AiHiddenStrip />)).toBe('')
  })
})

describe('the AI tab mark', () => {
  it('is an inline SVG labelled for assistive tech, only on tabs the AI opened', () => {
    world.tabs = [{ path: USER, permanent: true }, { path: AI, permanent: true, source: 'claude' }]
    const html = renderToStaticMarkup(<ViewerTabs />)
    expect(html.match(/<svg[^>]*aria-label="Opened by the AI"/g)).toHaveLength(1)
    expect(html).not.toContain('Opened by Claude')
  })
})
