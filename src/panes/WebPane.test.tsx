import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const dialog = vi.hoisted(() => ({ asked: [] as { message: string; options: unknown }[], answer: true }))
vi.mock('@tauri-apps/plugin-dialog', () => ({
  ask: async (message: string, options: unknown) => {
    dialog.asked.push({ message, options })
    return dialog.answer
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }))
vi.mock('../lib/api', () => ({ api: { webPaneProbe: async () => true } }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

vi.mock('../lib/settingsStore', async (orig) => {
  const real = await orig<typeof import('../lib/settingsStore')>()
  return { ...real, useSettings: real.getSettings }
})
const { confirmCloseLocked, openInBrowser, WEB_FRAME_REFERRER_POLICY, WEB_FRAME_SANDBOX, WebPane, WebPaneBody } = await import('./WebPane')
const { setWebBookmarks } = await import('../lib/settingsStore')
import type { WebPaneTarget, WebPaneView } from '../lib/webPanes'

const target: WebPaneTarget = { ok: true, bookmark: { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true }, url: 'http://127.0.0.1:8080/' }
const noop = () => {}
const render = (view: WebPaneView, t: WebPaneTarget = target, notice: string | null = null) =>
  renderToStaticMarkup(
    <WebPaneBody target={t} view={view} notice={notice} onReload={noop} onOpenInBrowser={noop} onDismissNotice={noop} onLoad={noop} />,
  )

describe('the web frame', () => {
  it('is sandboxed with scripts, its own origin and forms only', () => {
    expect(WEB_FRAME_SANDBOX.split(' ').sort()).toEqual(['allow-forms', 'allow-same-origin', 'allow-scripts'])
    const html = render({ phase: 'ready', attempt: 3 })
    expect(html).toContain(`sandbox="${WEB_FRAME_SANDBOX}"`)
    expect(html).toContain('src="http://127.0.0.1:8080/"')
    // Not no-referrer: under it a form POST carries `Origin: null` (A-0338). same-origin still hides Margin's address.
    expect(WEB_FRAME_REFERRER_POLICY).toBe('same-origin')
    expect(html).toContain('referrerPolicy="same-origin"')
    expect(html).not.toContain('no-referrer')
    for (const banned of ['allow-top-navigation', 'allow-popups', 'allow-downloads', 'allow-modals', 'allow-storage-access']) expect(html).not.toContain(banned)
  })

  it.each([
    ['hidden', 'hidden'],
    ['checking', 'Connecting to 127.0.0.1:8080'],
    ['down', 'Nothing is answering at 127.0.0.1:8080'],
  ] as const)('has no frame while %s', (phase, text) => {
    const html = render({ phase, attempt: 1 })
    expect(html).not.toContain('<iframe')
    if (phase !== 'hidden') expect(html).toContain(text)
  })

  it('offers Retry when the server is down', () => {
    expect(render({ phase: 'down', attempt: 1 })).toMatch(/<button[^>]*>Retry<\/button>/)
  })

  it('shows Loading over the frame until it loads', () => {
    expect(render({ phase: 'loading', attempt: 1 })).toContain('Loading 127.0.0.1:8080')
    expect(render({ phase: 'ready', attempt: 1 })).not.toContain('Loading')
  })

  it('shows the address read-only, Reload, Open in browser and the lock', () => {
    const html = render({ phase: 'ready', attempt: 1 })
    expect(html).toContain('>http://127.0.0.1:8080/</span>')
    expect(html).not.toContain('<input')
    expect(html).toMatch(/>Reload<\/button>/)
    expect(html).toMatch(/>Open in browser<\/button>/)
    expect(html).toContain('aria-label="Locked"')
    expect(render({ phase: 'ready', attempt: 1 }, { ...target, bookmark: { ...target.bookmark, locked: false } })).not.toContain('aria-label="Locked"')
  })

  it('an error target never has a frame or a way to open the address', () => {
    const html = render({ phase: 'ready', attempt: 1 }, { ok: false, title: 'This address is not allowed', detail: 'why' })
    expect(html).toContain('This address is not allowed')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('Open in browser')
  })

  it('shows a blocked navigation', () => {
    expect(render({ phase: 'ready', attempt: 1 }, target, 'https://example.com/x')).toContain('<code>https://example.com/x</code>')
  })
})

describe('header actions', () => {
  it('opens only an allowed address in the browser, normalized', async () => {
    const open = vi.fn(async () => undefined)
    await openInBrowser('http://localhost:3000', open)
    expect(open).toHaveBeenCalledWith('http://localhost:3000/')
    for (const bad of ['https://example.com/', 'file:///etc/passwd', 'http://127.0.0.1@evil.example/']) expect(openInBrowser(bad, open)).toBeUndefined()
    expect(open).toHaveBeenCalledOnce()
  })

  it('asks with the existing warning dialog before closing a locked pane', async () => {
    dialog.answer = false
    expect(await confirmCloseLocked('Dashboard')).toBe(false)
    expect(dialog.asked[dialog.asked.length - 1]).toEqual({
      message: '"Dashboard" is a locked web pane. Close it anyway?',
      options: { title: 'Locked web pane', kind: 'warning', okLabel: 'Close', cancelLabel: 'Keep open' },
    })
  })
})

describe('the pane', () => {
  const fakeApi = { id: 'web:1', isVisible: true, onDidVisibilityChange: () => ({ dispose: () => {} }), setTitle: () => {} }
  const renderPane = () => renderToStaticMarkup(<WebPane {...({ api: fakeApi, params: { bookmark: 'b1' } } as unknown as Parameters<typeof WebPane>[0])} />)

  it("never frames Margin's own origin (dev mode serves the app from http://localhost:1420)", () => {
    vi.stubGlobal('location', { origin: 'http://localhost:1420' })
    setWebBookmarks([{ id: 'b1', name: 'Self', url: 'http://localhost:1420/', locked: false }])
    const html = renderPane()
    expect(html).toContain('This address is not allowed')
    expect(html).not.toContain('<iframe')
    vi.stubGlobal('location', { origin: 'tauri://localhost' })
    expect(renderPane()).toContain('Connecting to localhost:1420')
    vi.unstubAllGlobals()
  })
})
