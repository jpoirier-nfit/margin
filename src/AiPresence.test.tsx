import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The menu opens from a `useState(false)`: `menuOpen` starts that state at true.
let menuOpen = false
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => (init === false && menuOpen ? [true, () => {}] : react.useState(init))) as typeof react.useState
  return { ...react, useState, default: { ...react, useState } }
})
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
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

type Store = typeof import('./lib/store')
let s: Store
let p: typeof import('./lib/presence')
let ui: typeof import('./AiPresence')
let tabsUi: typeof import('./ViewerTabs')
let perf = 0

const AI = '/a/ai-plan.md'
const USER = '/a/user-notes.md'

function lastCall(secsAgo: number, calls = 3) {
  p.noteActivity({ lastCall: 'margin_open_file', lastAtMs: 1, ageMs: secsAgo * 1000, calls, activeSecs: 60, connectedSecs: 300 })
}

/** Every element in a tree returned by a hook-free component, without rendering it. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}
const button = (node: ReactNode, cls: string) =>
  elements(node).find((e) => e.type === 'button' && e.props.className === cls) as ReactElement<{ onClick: () => unknown }>

beforeEach(async () => {
  perf = 9_000_000
  vi.spyOn(performance, 'now').mockImplementation(() => perf)
  vi.resetModules()
  s = await import('./lib/store')
  p = await import('./lib/presence')
  ui = await import('./AiPresence')
  tabsUi = await import('./ViewerTabs')
  await s.setRoot('/a')
  s.openFile(USER, true)
  s.openFile(AI, true, 'claude')
})
afterEach(() => {
  menuOpen = false
  vi.restoreAllMocks()
})

describe('the toolbar indicator, on the real store and clock', () => {
  it.each([
    [null, 'Connect AI agent', null],
    [0, 'AI active', 'last command 0s ago'],
    [59, 'AI active', 'last command 59s ago'],
    [60, 'AI connected', 'last command 1m ago'],
    [300, 'AI idle', 'last command 5m ago'],
  ] as const)('%s s after the last call reads %s', (secs, label, ago) => {
    if (secs !== null) lastCall(secs)
    const html = renderToStaticMarkup(<ui.AiPresence />)
    expect(html).toContain(label)
    if (ago) expect(html).toContain(ago)
    else expect(html).not.toContain('last command')
  })

  it('reads the age on the clock at render time', () => {
    lastCall(0)
    perf += 61_000
    expect(renderToStaticMarkup(<ui.AiPresence />)).toContain('AI connected')
  })
})

describe('the popover', () => {
  it('shows the address, the last command and the session count, never a token', () => {
    lastCall(5, 42)
    const html = renderToStaticMarkup(<ui.PresencePopover activity={p.getActivity()} port={47999} ageSecs={5} />)
    expect(html).toContain('127.0.0.1:47999')
    expect(html).toContain('margin_open_file')
    expect(html).toMatch(/<dt>Calls this session<\/dt><dd>42<\/dd>/)
    expect(html).not.toMatch(/token|Bearer/i)
  })
})

describe('the tab strip', () => {
  it('leaves hidden tabs out', async () => {
    lastCall(0)
    await s.closeFileTab(AI)
    const html = renderToStaticMarkup(<tabsUi.ViewerTabs />)
    expect(html).toContain(`data-path="${USER}"`)
    expect(html).not.toContain(`data-path="${AI}"`)
  })

  it("an AI tab's x says it hides while the AI is active and closes once it is not", () => {
    lastCall(0)
    expect(renderToStaticMarkup(<tabsUi.ViewerTabs />)).toContain('title="Hide while the AI is active (Option-click closes it)"')
    perf += 60_000
    const idle = renderToStaticMarkup(<tabsUi.ViewerTabs />)
    expect(idle).not.toContain('Hide while')
    expect(idle.match(/class="doc-close" title="Close"/g)).toHaveLength(2)
  })

  it("Option-click on an AI tab's x closes it while the AI is active; a plain click hides it", async () => {
    lastCall(0)
    const stop = vi.fn()
    await tabsUi.closeFromTabX(AI, { altKey: false, stopPropagation: stop })
    expect(s.getApp().tabs.tabs.find((t) => t.path === AI)?.hidden).toBe(true)
    s.restoreTab(AI)
    await tabsUi.closeFromTabX(AI, { altKey: true, stopPropagation: stop })
    expect(s.getApp().tabs.tabs.find((t) => t.path === AI)).toBeUndefined()
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it('marks only the AI tab with a labelled inline SVG', () => {
    const html = renderToStaticMarkup(<tabsUi.ViewerTabs />)
    expect(html.match(/<svg[^>]*aria-label="Opened by the AI"/g)).toHaveLength(1)
  })
})

describe('the hidden AI tabs, in the menu of the AI button', () => {
  beforeEach(async () => {
    lastCall(0)
    await s.closeFileTab(AI)
  })

  it('has a chip for each hidden tab, with an always-present close anyway', () => {
    menuOpen = true
    const html = renderToStaticMarkup(<ui.AiPresence />)
    const menu = html.slice(html.indexOf('role="dialog"'))
    expect(menu).toContain('aria-label="Hidden AI tabs"')
    expect(menu).toContain('ai-plan.md')
    expect(menu).toContain('aria-label="Close ai-plan.md anyway"')
  })

  it('has no row of its own under the toolbar; the closed button says how many are hidden', async () => {
    // @ts-expect-error type error without @types/node package
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')).not.toContain('AiHiddenStrip')
    const text = () => renderToStaticMarkup(<ui.AiPresence />).replace(/<[^>]+>/g, '')
    expect(text()).toContain('1 hidden')
    s.restoreTab(AI)
    expect(text()).not.toContain('hidden')
  })

  it("a chip's click shows the tab again", () => {
    const chips = ui.HiddenChips({ hidden: s.getApp().tabs.tabs.filter((t) => t.hidden) })
    button(chips, 'ai-chip-show').props.onClick()
    expect(s.getApp().tabs.tabs.find((t) => t.path === AI)?.hidden).toBeUndefined()
    expect(s.getApp().tabs.active).toBe(AI)
  })

  it("a chip's x closes the tab even while the AI is active", async () => {
    const chips = ui.HiddenChips({ hidden: s.getApp().tabs.tabs.filter((t) => t.hidden) })
    await button(chips, 'ai-chip-x').props.onClick()
    expect(s.getApp().tabs.tabs.find((t) => t.path === AI)).toBeUndefined()
  })

  it('is not drawn when nothing is hidden', () => {
    s.restoreTab(AI)
    menuOpen = true
    expect(renderToStaticMarkup(<ui.AiPresence />)).not.toContain('Hidden AI tabs')
  })
})
