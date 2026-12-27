import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { IDockviewPanelHeaderProps } from 'dockview-react'

const tab = vi.hoisted(() => ({ props: null as null | { hideClose?: boolean; closeActionOverride?: () => void } }))
vi.mock('dockview-react', () => ({
  DockviewDefaultTab: (p: { hideClose?: boolean; closeActionOverride?: () => void }) => {
    tab.props = p
    return null
  },
}))
const dialog = vi.hoisted(() => ({ asked: 0, answer: false }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: async () => (dialog.asked++, dialog.answer) }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))
vi.mock('./lib/api', () => ({
  api: {
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
const saved = JSON.stringify({
  webBookmarks: [
    { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true },
    { id: 'b2', name: 'Docs', url: 'http://localhost:3000/', locked: false },
  ],
})
vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'margin.settings.v1' ? saved : null), setItem: () => undefined })
vi.mock('./lib/settingsStore', async (orig) => {
  const real = await orig<typeof import('./lib/settingsStore')>()
  return { ...real, useSettings: real.getSettings }
})
vi.mock('./lib/store', async (orig) => {
  const real = await orig<typeof import('./lib/store')>()
  return { ...real, useApp: real.getApp }
})

const { PaneTab } = await import('./PaneActions')

function renderTab(id: string, params: Record<string, unknown>) {
  const close = vi.fn()
  const api = { id, close, location: { type: 'grid' }, setTitle: () => {} }
  const html = renderToStaticMarkup(<PaneTab {...({ api, containerApi: {}, params } as unknown as IDockviewPanelHeaderProps)} />)
  return { html, close, props: tab.props! }
}

describe('a web pane tab', () => {
  it('a locked one shows the lock and its x asks before closing', async () => {
    const { html, close, props } = renderTab('web:1', { bookmark: 'b1' })
    expect(html).toContain('aria-label="Locked"')
    expect(props.hideClose).toBe(false)
    dialog.asked = 0
    dialog.answer = false
    props.closeActionOverride!()
    await vi.waitFor(() => expect(dialog.asked).toBe(1))
    expect(close).not.toHaveBeenCalled()
    dialog.answer = true
    props.closeActionOverride!()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  })

  it('an unlocked one has no lock and closes at once', async () => {
    const { html, close, props } = renderTab('web:2', { bookmark: 'b2' })
    expect(html).not.toContain('aria-label="Locked"')
    dialog.asked = 0
    props.closeActionOverride!()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(dialog.asked).toBe(0)
  })

  it('other panes keep the default close', () => {
    expect(renderTab('git', {}).props.closeActionOverride).toBeUndefined()
    expect(renderTab('viewer', {}).props.hideClose).toBe(true)
  })

  it('a split pane closes at once and is remembered for reopening', async () => {
    const { setRoot } = await import('./lib/store')
    const { takeClosed } = await import('./lib/closedTabs')
    await setRoot('/r')
    const { close, props } = renderTab('split:1', { path: '/r/a', direction: 'below' })
    props.closeActionOverride!()
    expect(close).toHaveBeenCalledOnce()
    expect(takeClosed('/r')).toEqual({ kind: 'split', root: '/r', path: '/r/a', direction: 'below' })
  })

  it('a split pane carries the AI mark only when the AI opened it, and closes either way', () => {
    expect(renderTab('split:1', { path: '/a' }).html).toContain('Opened by the AI')
    const own = renderTab('split:2', { path: '/a', owner: true })
    expect(own.html).not.toContain('Opened by the AI')
    expect(own.props.hideClose).toBe(false)
  })
})
