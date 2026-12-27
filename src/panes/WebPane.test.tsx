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
const { BLOCKED_URL_CHARS, blockedLinkToOpen, confirmCloseLocked, GestureTrail, openInBrowser, WEB_FRAME_REFERRER_POLICY, WEB_FRAME_SANDBOX, WebPane, WebPaneBody } = await import('./WebPane')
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

describe('a blocked external link', () => {
  const renderWith = (notice: string, onOpenBlocked?: (u: string) => void) =>
    renderToStaticMarkup(
      <WebPaneBody target={target} view={{ phase: 'ready', attempt: 1 }} notice={notice} onReload={noop} onOpenInBrowser={noop} onOpenBlocked={onOpenBlocked} onDismissNotice={noop} onLoad={noop} />,
    )
  const noticeButtons = (html: string) => (html.match(/<div class="web-notice"[\s\S]*?<\/div>/)?.[0].match(/>Open in browser<\/button>/g) ?? []).length

  it('is offered with a button for http and https to another host', () => {
    expect(blockedLinkToOpen('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c')
    expect(blockedLinkToOpen('http://example.com')).toBe('http://example.com/')
    expect(noticeButtons(renderWith('https://example.com/a', noop))).toBe(1)
  })

  it('is not offered for another scheme, loopback, a user name or a possibly cut address', () => {
    for (const bad of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'mailto:a@example.com',
      'data:text/html,x',
      'ftp://example.com/',
      'asset://localhost/x',
      'tauri://localhost/',
      'margin-pdf://localhost/x.pdf',
      'about:blank',
      'http://localhost:9999/',
      'http://app.localhost/',
      'http://127.0.0.2/',
      'http://[::1]:8080/',
      'http://0.0.0.0/',
      'https://user:pw@example.com/',
      'HTTPS://example.com/',
      'https://exa mple.com/',
      `https://example.com/${'a'.repeat(BLOCKED_URL_CHARS)}`.slice(0, BLOCKED_URL_CHARS),
      '',
    ])
      expect(blockedLinkToOpen(bad), bad).toBeNull()
    expect(noticeButtons(renderWith('file:///etc/passwd', noop))).toBe(0)
    expect(noticeButtons(renderWith('http://localhost:9999/', noop))).toBe(0)
  })

  it('never opens by itself: rendering the notice calls nothing', () => {
    const open = vi.fn()
    renderWith('https://example.com/a', open)
    expect(open).not.toHaveBeenCalled()
  })

  it('has no button when the pane gives no way to open it', () => {
    expect(noticeButtons(renderWith('https://example.com/a'))).toBe(0)
  })
})

describe('back and forward buttons', () => {
  type Props = Record<string, unknown> & { children?: unknown }
  /** The props of every element of one type in what `WebPaneBody` draws. */
  const find = (node: unknown, type: string): Props[] => {
    if (Array.isArray(node)) return node.flatMap((n) => find(n, type))
    if (typeof node !== 'object' || node === null || !('props' in node)) return []
    const el = node as { type: unknown; props: Props }
    return [...(el.type === type ? [el.props] : []), ...find(el.props.children, type)]
  }
  const draw = (extra: Partial<Parameters<typeof WebPaneBody>[0]>) =>
    WebPaneBody({ target, view: { phase: 'ready', attempt: 1 }, notice: null, onReload: noop, onOpenInBrowser: noop, onDismissNotice: noop, onLoad: noop, ...extra })
  const button = (node: unknown, label: string) => find(node, 'button').find((p) => p['aria-label'] === label)!

  it('sit under the address, before Reload and Open in browser', () => {
    const html = render({ phase: 'ready', attempt: 1 })
    const at = ['class="dim ellipsis web-url"', 'aria-label="Back"', 'aria-label="Forward"', '>Reload<', '>Open in browser<'].map((s) => html.indexOf(s))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('are disabled when there is nowhere to go', () => {
    const state = (can?: { back: boolean; forward: boolean }) => ['Back', 'Forward'].map((l) => button(draw({ can }), l).disabled)
    expect(state()).toEqual([true, true])
    expect(state({ back: true, forward: false })).toEqual([false, true])
    expect(state({ back: false, forward: true })).toEqual([true, false])
  })

  it('ask for their own direction', () => {
    const onGo = vi.fn()
    const node = draw({ can: { back: true, forward: true }, onGo })
    for (const l of ['Back', 'Forward']) (button(node, l).onClick as () => void)()
    expect(onGo.mock.calls).toEqual([['back'], ['forward']])
  })

  it('the frame reports the pointer coming and going', () => {
    const onPointer = vi.fn()
    const [frame] = find(draw({ onPointer }), 'iframe')
    ;(frame.onMouseEnter as () => void)()
    ;(frame.onMouseLeave as () => void)()
    expect(onPointer.mock.calls).toEqual([[true], [false]])
  })
})

describe('the gesture trail', () => {
  it('draws a line through its points, and nothing without a gesture', () => {
    const html = renderToStaticMarkup(<GestureTrail points={[{ x: 50, y: 20 }, { x: 30, y: 25 }]} />)
    expect(html).toContain('class="web-trail"')
    expect(html).toContain('points="50,20 30,25"')
    expect(renderToStaticMarkup(<GestureTrail points={[]} />)).toBe('')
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
