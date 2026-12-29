import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The popups open from a `useState(false)`: `popupsOpen` starts that state at true. The stores have no server
// snapshot, so a server render reads the client one.
let popupsOpen = true
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => (init === false && popupsOpen ? [true, () => {}] : react.useState(init))) as typeof react.useState
  const useSyncExternalStore = ((sub, get, server) => react.useSyncExternalStore(sub, get, server ?? get)) as typeof react.useSyncExternalStore
  const hooks = { useState, useSyncExternalStore }
  return { ...react, ...hooks, default: { ...react, ...hooks } }
})
vi.mock('react-dom', async (orig) => ({ ...(await orig<typeof import('react-dom')>()), createPortal: (node: unknown) => node }))
vi.mock('./lib/api', () => ({ api: {} }))
vi.mock('./lib/theme', () => ({ useThemeSetting: () => 'dark', nextSetting: () => 'light', setThemeSetting: () => {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
vi.stubGlobal('document', { body: {} })

const { AiPresence } = await import('./AiPresence')
const { SettingsMenu } = await import('./SettingsMenu')
const { useShortcutsRow } = await import('./ToolbarExtras')
const { UpdateNotices, updateNotice } = await import('./UpdateBar')
const { noteActivity } = await import('./lib/presence')
const { LOCAL_CHECK_REFUSED } = await import('./lib/updateRequest')
type Updates = import('./UpdateBar').Updates

// @ts-expect-error type error without @types/node package
const { readFileSync } = await import('node:fs')
const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8')
const css = read('./styles.css').replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of every rule for exactly `selector`, later ones winning. */
function rule(selector: string): Record<string, string> {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector)
  return Object.fromEntries(found.flatMap((m) => m[2].split(';')).filter((d) => d.trim()).map((d) => {
    const at = d.indexOf(':')
    return [d.slice(0, at).trim(), d.slice(at + 1).trim()]
  }))
}

const check = { current: '0.5.0', latest: '0.6.0', newer: true, tag: 'v0.6.0', notesUrl: 'https://example.com/notes', restartPending: false }
const updates = (over: Partial<Updates> = {}): Updates => ({
  dev: false, mode: 'release', status: null, release: { kind: 'idle' }, message: null, asking: false, failureDismissed: false,
  check: () => {}, ask: () => {}, cancel: () => {}, install: () => {}, restart: () => {}, dismiss: () => {}, ...over,
})
const settings = (u = updates()) => renderToStaticMarkup(<SettingsMenu updates={u} />)
/** The Settings section titled `title`, up to its end. */
const section = (html: string, title: string) => html.split('<section>').find((s) => s.includes(`<div class="search-group">${title}</div>`)) ?? ''
/** The button in the bar, before the popup. */
const barButton = (html: string) => /<button.*?<\/button>/.exec(html)![0]

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}

beforeEach(() => {
  popupsOpen = true
})

describe('the bar layout', () => {
  const app = read('./App.tsx')
  const bar = app.slice(app.indexOf('<div className="toolbar">'), app.indexOf('{app.error && ('))

  it('goes back/forward, folder, search, waiting files, AI status, View, Settings, and holds nothing else', () => {
    const order = ['<HistoryButtons />', '<RootBar ', '<SearchBox />', '<span className="toolbar-right">', '<WaitingMenu />', '<AiPresence />', '>View</button>', '<SettingsMenu '].map((s) => bar.indexOf(s))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    for (const gone of ['ThemeToggle', 'Shortcuts', 'ConnectClaude', 'UpdateBar']) expect(bar).not.toContain(`<${gone}`)
  })

  it('centres a wider search between equal sides, and only the search gives way in a narrow window', () => {
    const [left, search, right] = rule('.toolbar')['grid-template-columns'].match(/minmax\([^)]*\)/g)!
    expect(rule('.toolbar').display).toBe('grid')
    expect(left).toBe('minmax(max-content, 1fr)')
    expect(right).toBe(left)
    const [, min, max] = /minmax\((\d+)px, (\d+)px\)/.exec(search)!.map(Number)
    expect(min).toBeLessThanOrEqual(120)
    expect(max).toBeGreaterThan(240)
    expect(rule('.search')['min-width']).toBe('0')
    expect(rule('.search').width).toBeUndefined()
  })
})

describe('the AI status', () => {
  it('reads "Connect AI agent" with no agent connected, and still says what connecting allows', () => {
    const pill = barButton(renderToStaticMarkup(<AiPresence />))
    expect(pill.replace(/<[^>]*>/g, '')).toBe('Connect AI agent')
    expect(pill).toContain('including files such as .env')
  })

  it('shortens to "AI idle · 16m"; the popup has the full line and Connect AI agent', () => {
    noteActivity({ lastCall: 'margin_open_file', lastAtMs: 1, ageMs: 16 * 60_000, calls: 3, activeSecs: 60, connectedSecs: 300 })
    const html = renderToStaticMarkup(<AiPresence />)
    expect(barButton(html).replace(/<[^>]*>/g, '')).toBe('AI idle · 16m')
    const popup = html.slice(html.indexOf('role="dialog"'))
    expect(popup).toContain('AI idle · last command 16m ago')
    expect(popup).toContain('>Connect AI agent</button>')
  })
})

describe('Settings holds what left the bar', () => {
  it('has the theme under Appearance', () => {
    expect(section(settings(), 'Appearance')).toContain('aria-pressed="true">Dark</button>')
  })

  it('has every shortcut under Shortcuts', () => {
    expect(section(settings(), 'Shortcuts')).toContain('Keyboard shortcuts')
    const Fold = () => useShortcutsRow('').fold
    const s = renderToStaticMarkup(<Fold />)
    expect(s.match(/<kbd>/g)!.length).toBeGreaterThan(20)
    expect(s).toContain('<kbd>Cmd-W</kbd>')
  })

  it('has the version text and Check for update under Updates', () => {
    const s = section(settings(updates({ release: { kind: 'upToDate', current: '0.5.0' } })), 'Updates')
    expect(s).toContain('Up to date (0.5.0)')
    expect(s).toContain('>Check for update</button>')
  })

  it('has the local updater there too, with its messages', () => {
    const s = section(settings(updates({ mode: 'local', message: 'Checking main' })), 'Updates')
    expect(s).toContain('>Check for update</button>')
    expect(s).toContain('Checking main')
  })
})

describe('an update that is ready', () => {
  const available = updates({ release: { kind: 'available', check } })

  it('puts a dot on Settings, and Updates says which version and offers it', () => {
    const html = settings(available)
    expect(barButton(html)).toContain('update-dot')
    expect(barButton(html)).toContain('aria-label="Settings, update 0.6.0 ready"')
    expect(section(html, 'Updates')).toContain('Update available: 0.6.0')
    expect(section(html, 'Updates')).toContain('>Install 0.6.0...</button>')
  })

  it('keeps the dot for an installed update that waits for a restart', () => {
    const html = settings(updates({ release: { kind: 'installed', version: '0.6.0' } }))
    expect(barButton(html)).toContain('update-dot')
    expect(section(html, 'Updates')).toContain('>Restart</button>')
  })

  it.each([['idle', { kind: 'idle' }], ['up to date', { kind: 'upToDate', current: '0.5.0' }]] as const)('shows nothing on the bar when %s', (_, release) => {
    const u = updates({ release })
    popupsOpen = false
    expect(settings(u)).not.toContain('update-dot')
    expect(renderToStaticMarkup(<UpdateNotices updates={u} />)).toBe('')
  })

  it('asks before installing only while asking; cancelling leaves the update ready', () => {
    expect(renderToStaticMarkup(<UpdateNotices updates={{ ...available, asking: true }} />)).toContain('Install Margin 0.6.0?')
    expect(renderToStaticMarkup(<UpdateNotices updates={available} />)).toBe('')
  })
})

describe('update progress and failures, which need no open Settings to be seen', () => {
  const status = (state: 'building' | 'failed', message: string) => ({ state, rev: 'abcdef1234', message, time: 1 })

  it.each([
    ['a running install', updates({ release: { kind: 'working', phase: 'downloading', version: '0.6.0' } }), 'Downloading 0.6.0…', false],
    ['a failed release update', updates({ release: { kind: 'failed', message: 'no network' } }), 'Update failed: no network', true],
    ['a local build', updates({ mode: 'local', status: status('building', '') }), 'Updating… building abcdef1', false],
    ['a failed local build', updates({ mode: 'local', status: status('failed', 'tsc failed') }), 'Update failed', true],
    ['a refused AI request', updates({ mode: 'local', message: LOCAL_CHECK_REFUSED }), LOCAL_CHECK_REFUSED, true],
  ])('says %s under the bar', (_, u, text, canDismiss) => {
    expect(updateNotice(u)).toMatchObject({ text, canDismiss })
    const dismiss = vi.fn()
    const buttons = elements(UpdateNotices({ updates: { ...u, dismiss } })).filter((e) => e.type === 'button')
    expect(buttons).toHaveLength(canDismiss ? 1 : 0)
    if (canDismiss) (buttons[0].props.onClick as () => void)()
    expect(dismiss).toHaveBeenCalledTimes(canDismiss ? 1 : 0)
  })

  it('leaves out a failed local build once dismissed', () => {
    expect(updateNotice(updates({ mode: 'local', status: status('failed', 'x'), failureDismissed: true }))).toBeNull()
  })
})
