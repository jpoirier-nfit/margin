import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The section's `useState` slots, kept between draws, so a test can type and submit without a DOM. */
const state = vi.hoisted(() => ({ slots: [] as unknown[], next: 0 }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (initial: unknown) => {
    const i = state.next++
    if (!(i in state.slots)) state.slots[i] = initial
    return [state.slots[i], (v: unknown) => void (state.slots[i] = v)]
  },
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: async () => true }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))
vi.mock('./lib/api', () => ({ api: {} }))
vi.mock('./lib/settingsStore', async (orig) => {
  const real = await orig<typeof import('./lib/settingsStore')>()
  return { ...real, useSettings: real.getSettings }
})

const { WebPaneSettings } = await import('./WebPaneSettings')
const { getSettings, setWebBookmarks } = await import('./lib/settingsStore')

const SAVED = { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: false }
const WARNING =
  '<strong>Do not use a web pane as a full browser.</strong> For security, connect only to local services and things you control. Use your normal browser for everything else.'
const HINT = 'Only pages on this Mac: localhost or 127.0.0.1.'
const OTHER_HOST = 'Web panes open only pages on this Mac. Use your browser for this one.'
const NOT_WEB = 'That is not a web page address.'
const CREDENTIALS = 'Take the name and password out of the address.'

type Props = Record<string, unknown> & { children?: unknown }
/** The props of every element in `node` that `match` accepts. */
const find = (node: unknown, match: (type: unknown, p: Props) => boolean): Props[] => {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, match))
  if (typeof node !== 'object' || node === null || !('props' in node)) return []
  const el = node as { type: unknown; props: Props }
  return [...(match(el.type, el.props) ? [el.props] : []), ...find(el.props.children, match)]
}
const draw = (): ReactNode => {
  state.next = 0
  return WebPaneSettings({ onOpen: () => {} })
}
const field = (label: string) => find(draw(), (_, p) => p['aria-label'] === label)[0]
const type = (label: string, value: string) => (field(label).onChange as (e: unknown) => void)({ target: { value } })
const submit = () => (find(draw(), (t) => t === 'form')[0].onSubmit as (e: unknown) => void)({ preventDefault: () => {} })
const alerts = () => find(draw(), (_, p) => p.role === 'alert').map((p) => p.children)

beforeEach(() => {
  state.slots = []
  setWebBookmarks([SAVED])
})

describe('the web pane warning', () => {
  it.each([
    ['an empty list', []],
    ['a full list', Array.from({ length: 50 }, (_, i) => ({ ...SAVED, id: `b${i + 1}`, name: `Page ${i + 1}`, url: `http://localhost:${i + 1}/` }))],
  ])('is first in the section with %s, with no way to dismiss it', (_, list) => {
    setWebBookmarks(list)
    const html = renderToStaticMarkup(draw())
    expect(html.match(/class="bookmark-name"/g) ?? []).toHaveLength(list.length)
    expect(html).toMatch(/^<section><div class="settings-title">Web panes<\/div><div class="[^"]*web-warning[^"]*">/)
    const box = html.match(/<div class="[^"]*web-warning[^"]*">([\s\S]*?)<\/div>/)?.[1]
    expect(box).toBe(WARNING)
  })
})

describe('the address field', () => {
  it('has the hint under it', () => {
    const html = renderToStaticMarkup(draw())
    expect(html).toContain(HINT)
    expect(html.indexOf(HINT)).toBeGreaterThan(html.indexOf('aria-label="Bookmark address"'))
  })

  const refused = [
    ['another host', 'https://example.com/', OTHER_HOST],
    ['a look-alike name', 'http://localhost.evil.example/', OTHER_HOST],
    ['a look-alike in another alphabet', 'http://l\u043ecalhost:8080/', OTHER_HOST],
    ['another spelling of loopback', 'http://0x7f.1/', OTHER_HOST],
    ['a local name in front of another host', 'http://127.0.0.1@evil.example/', OTHER_HOST],
    ['a local name and port in front of another host', 'http://127.0.0.1:80@evil.example/', OTHER_HOST],
    ['a local name as the user name', 'http://localhost:pass@127.0.0.1:8080/', CREDENTIALS],
    ['a file', 'file:///etc/passwd', NOT_WEB],
    ['a file with a space in its name', 'file:///Users/me/My page.html', NOT_WEB],
    ['a script', 'javascript:alert(1)', NOT_WEB],
    ['a word', 'hello', NOT_WEB],
    ['words', 'hello world', NOT_WEB],
    ['another host without its scheme', 'example.com', OTHER_HOST],
    ['another host and port without its scheme', 'example.com:8080/x', OTHER_HOST],
    ['a look-alike without its scheme', '127.0.0.1.evil.example', OTHER_HOST],
    ['a name and password', 'http://user:pass@127.0.0.1:8080/', CREDENTIALS],
    ['a name', 'http://user@localhost:8080/', CREDENTIALS],
  ]

  it.each(refused)('refuses %s: nothing saved, the text stays, the reason shows', (_, url, reason) => {
    type('Bookmark name', 'Mine')
    type('Bookmark address', url)
    submit()
    expect(getSettings().webBookmarks).toEqual([SAVED])
    expect(field('Bookmark name').value).toBe('Mine')
    expect(field('Bookmark address').value).toBe(url)
    expect(alerts()).toEqual([reason])
  })

  it('refuses the same way when a bookmark is edited', () => {
    const edit = find(draw(), (t, p) => t === 'button' && p.children === 'Edit')[0]
    ;(edit.onClick as () => void)()
    type('Bookmark address', 'https://example.com/')
    submit()
    expect(getSettings().webBookmarks).toEqual([SAVED])
    expect(field('Bookmark address').value).toBe('https://example.com/')
    expect(alerts()).toEqual([OTHER_HOST])
  })

  it('saves an allowed address and empties the fields', () => {
    type('Bookmark name', 'Docs')
    type('Bookmark address', 'http://localhost:3000')
    submit()
    expect(getSettings().webBookmarks.map((b) => b.url)).toEqual([SAVED.url, 'http://localhost:3000/'])
    expect(field('Bookmark address').value).toBe('')
    expect(alerts()).toEqual([])
  })
})
