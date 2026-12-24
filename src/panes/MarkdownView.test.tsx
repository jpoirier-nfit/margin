import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  openFile: vi.fn(), revealFolder: vi.fn(), setAnchorTo: vi.fn(), setJumpTo: vi.fn(), setTabNotice: vi.fn(),
}))
const opener = vi.hoisted(() => ({ openUrl: vi.fn(async () => undefined) }))
vi.mock('../lib/store', () => ({ getApp: () => ({ root: '/work/proj' }), useApp: () => ({ anchorTo: null }), ...store }))
vi.mock('../lib/api', () => ({
  api: { canonicalize: async (p: string) => p, stat: async () => ({ is_dir: false }) },
}))
vi.mock('@tauri-apps/plugin-opener', () => opener)

import { MarkdownView, MdLink, type LinkProps } from './MarkdownView'

const FROM = '/work/proj/docs/guide.md'
const ROOT = '/work/proj'
const render = (text: string, path: string | null = FROM) => renderToStaticMarkup(<MarkdownView text={text} path={path} root={ROOT} />)

type Handlers = { onClick: (e: unknown) => void; onKeyDown: (e: unknown) => void; href?: string }
const link = (href: string, over: Partial<LinkProps> = {}) =>
  MdLink({ href, children: 'x', from: FROM, root: ROOT, container: { current: null }, ...over }) as ReactElement<Handlers>
const click = () => ({ preventDefault: vi.fn(), button: 0, metaKey: false })
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => vi.clearAllMocks())

describe('rendered Markdown links', () => {
  it('a file link has no href, a pointer class, keyboard focus and the project-relative path as its tooltip', () => {
    const html = render('[other](./other.md) [code](../src/a.ts#L42) [part](other.md#set-up)')
    expect(html).toContain('<a class="md-link" role="link" tabindex="0" title="docs/other.md">other</a>')
    expect(html).toContain('title="src/a.ts, line 42"')
    expect(html).toContain('title="docs/other.md#set-up"')
    expect(html).not.toMatch(/<a[^>]*href="[^"]*other\.md/)
  })

  it('keeps a file:// href for the resolver and shows where it points', () => {
    expect(render('[f](file:///work/proj/README.md)')).toContain('<a class="md-link" role="link" tabindex="0" title="README.md">f</a>')
  })

  it('a link outside the root shows its absolute path, as text', () => {
    expect(render('[p](../../../etc/passwd)')).toContain('title="/etc/passwd"')
  })

  it('a web link keeps its href with the URL as its tooltip', () => {
    expect(render('[w](https://example.com/a)')).toContain('<a href="https://example.com/a" title="https://example.com/a">w</a>')
  })

  it.each([
    ['file: with another host', '[x](file://evil/share)'],
    ['file: with one slash', '[x](file:/etc/passwd)'],
    ['a file: autolink with another host', '<file://evil/share>'],
    ['a broken escape', '[x](./%zz.md)'],
    ['an encoded NUL', '[x](./a%00.md)'],
    ['an href over the length bound', `[x](${'a'.repeat(5000)}.md)`],
    ['javascript:', '[x](javascript:alert(1))'],
    ['data:', '[x](data:text/html,x)'],
    ['blob:', '[x](blob:https://example.com/1)'],
    ['tauri:', '[x](tauri://localhost/index.html)'],
    ['asset:', '[x](asset://localhost/etc/passwd)'],
    ['mailto:', '[x](mailto:a@example.com)'],
    ['//host', '[x](//example.com/x)'],
    ['the app origin', '[x](http://tauri.localhost/)'],
    ['the IPC origin', '[x](http://ipc.localhost/x)'],
    ['localhost', '<http://localhost:1420/>'],
  ])('a link that does nothing (%s) renders with no href and no click handler', (_n, md) => {
    const html = render(md)
    expect(html).toMatch(/<a class="md-link-none"/)
    expect(html).not.toMatch(/<a[^>]* href=/)
    expect(html).not.toMatch(/javascript:|data:text/)
  })

  it('a file: autolink inside the root resolves like any file link', () => {
    expect(render('<file:///work/proj/README.md>')).toContain('<a class="md-link" role="link" tabindex="0" title="README.md">')
  })

  it('an image never keeps a file: src', () => {
    const html = render('![i](file:///etc/x.png)')
    expect(html).toContain('<img')
    expect(html).not.toContain('file:')
  })

  it('a relative image never keeps its raw src: it waits for the checked asset URL', () => {
    const html = render('![a](a.png) ![b](<../other/image (1).png>)')
    expect(html).toContain('<img alt="a"/>')
    expect(html).toContain('<img alt="b"/>')
    expect(html).not.toContain('src=')
  })

  it('a same-document heading link has no href and its fragment as its tooltip', () => {
    expect(render('[s](#set-up)')).toContain('<a class="md-link" role="link" tabindex="0" title="#set-up">s</a>')
  })
})

describe('rendered Markdown headings', () => {
  it('get prefixed GitHub ids, duplicates numbered', () => {
    const html = render('# Set up\n\n## Set up\n\n### C++ & Rust!')
    expect(html).toContain('<h1 id="user-content-set-up">')
    expect(html).toContain('<h2 id="user-content-set-up-1">')
    expect(html).toContain('<h3 id="user-content-c--rust">')
  })

  it('a heading cannot take an app id or a window global name', () => {
    const html = render('# root\n\n# location')
    expect(html).not.toMatch(/id="(root|location)"/)
    expect(html).toContain('id="user-content-root"')
  })

  it('footnote references, back links and their targets use the footnote prefix, both ways', () => {
    const html = render('Text[^1]\n\n[^1]: Note')
    expect(html).toContain('<li id="footnote-fn-1">')
    expect(html).toMatch(/<a class="md-link" id="footnote-fnref-1"[^>]*title="#footnote-fn-1"/)
    expect(html).toMatch(/<a class="md-link"[^>]*title="#footnote-fnref-1"/)
    expect(html).toContain('<h2 class="sr-only" id="footnote-label">')
  })

  it('a heading named like a footnote never shares its id', () => {
    const html = render('# fn-1\n\nText[^1]\n\n[^1]: Note')
    expect(html).toContain('<h1 id="user-content-fn-1">')
    expect(html).toContain('<li id="footnote-fn-1">')
  })

  it('a link id that is not a footnote id is dropped', () => {
    const el = link('#x', { id: 'root' })
    expect((el.props as Record<string, unknown>).id).toBeUndefined()
  })

  it('numbers duplicates per document: rendering again starts over', () => {
    expect(render('# A')).toContain('<h1 id="user-content-a">')
    expect(render('# A')).toContain('<h1 id="user-content-a">')
  })

  it('raw HTML in the Markdown shows as text, never as an element with an id or a link', () => {
    const html = render('<a id="root" href="javascript:alert(1)">x</a>\n\n<h1 id="root">y</h1>')
    expect(html).not.toContain('id="root"')
    expect(html).not.toMatch(/<a |<h1/)
    expect(html).toContain('&lt;a id=')
  })

  it('sits in its .markdown box, or the class it is given', () => {
    expect(render('x')).toMatch(/^<div class="markdown"><p>x<\/p><\/div>$/)
    expect(renderToStaticMarkup(<MarkdownView text="x" path={FROM} root={ROOT} className="markdown note-preview" />)).toMatch(/^<div class="markdown note-preview">/)
  })
})

describe('rendered Markdown images', () => {
  it.each(['wide.png', 'diagram.svg'])('a lone %s on its own line renders as a centred figure paragraph', (f) => {
    expect(render(`Intro\n\n![a](${f})\n\nOutro`)).toContain('<p class="md-figure"><img alt="a"/></p>')
  })

  it('an image beside text stays an ordinary inline paragraph', () => {
    const html = render('See ![a](a.png) here')
    expect(html).toContain('<p>See <img alt="a"/> here</p>')
    expect(html).not.toContain('md-figure')
  })

  it('two images in one paragraph are not a lone figure', () => {
    expect(render('![a](a.png) ![b](b.svg)')).not.toContain('md-figure')
  })

  it('styles: a figure image shrinks to the column, keeps proportions, is centred and is never stretched', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    const rule = css.match(/\.markdown p\.md-figure img \{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/max-width: 100%/)
    expect(rule).toMatch(/height: auto/)
    expect(rule).toMatch(/margin-inline: auto/)
    expect(rule).toMatch(/display: block/)
    expect(css).toMatch(/\.markdown > p\.md-figure \{[^}]*max-width: 100%/)
    const imgRules = [...css.matchAll(/([^{}]*)\{([^}]*)\}/g)].filter(([, sel]) => /\.markdown[^,]*img/.test(sel)).map(([, , body]) => body)
    expect(imgRules.length).toBeGreaterThan(0)
    for (const body of imgRules) expect(body).not.toMatch(/(^|[\s;])(min-)?width:/)
  })
})

describe('clicking a link', () => {
  it('a file link stops the window navigating and opens the resolved path in the app', async () => {
    const e = click()
    link('../src/a.ts#L7').props.onClick(e)
    await settle()
    expect(e.preventDefault).toHaveBeenCalled()
    expect(store.openFile).toHaveBeenCalledWith('/work/proj/src/a.ts', true)
    expect(store.setJumpTo).toHaveBeenCalledWith({ path: '/work/proj/src/a.ts', line: 7 })
    expect(opener.openUrl).not.toHaveBeenCalled()
  })

  it('Cmd-click acts like a click', async () => {
    link('./other.md').props.onClick({ ...click(), metaKey: true })
    await settle()
    expect(store.openFile).toHaveBeenCalledWith('/work/proj/docs/other.md', true)
  })

  it('Enter on a focused file link follows it; other keys do nothing', async () => {
    const el = link('./other.md')
    const space = { key: ' ', preventDefault: vi.fn() }
    el.props.onKeyDown(space)
    await settle()
    expect(store.openFile).not.toHaveBeenCalled()
    expect(space.preventDefault).not.toHaveBeenCalled()
    const enter = { key: 'Enter', preventDefault: vi.fn() }
    el.props.onKeyDown(enter)
    await settle()
    expect(enter.preventDefault).toHaveBeenCalled()
    expect(store.openFile).toHaveBeenCalledWith('/work/proj/docs/other.md', true)
  })

  it('an anchor scrolls the preview it is in', () => {
    const heading = { id: 'user-content-set-up', scrollIntoView: vi.fn() }
    const box = { querySelectorAll: () => [heading] } as unknown as HTMLElement
    const e = click()
    link('#set-up', { container: { current: box } }).props.onClick(e)
    expect(e.preventDefault).toHaveBeenCalled()
    expect(heading.scrollIntoView).toHaveBeenCalled()
    expect(store.openFile).not.toHaveBeenCalled()
  })

  it('an http link opens in the browser and not in the window', () => {
    const e = click()
    link('https://example.com/a').props.onClick(e)
    expect(e.preventDefault).toHaveBeenCalled()
    expect(opener.openUrl).toHaveBeenCalledWith('https://example.com/a')
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'mailto:a@example.com', 'vscode://x', '#', 'http://tauri.localhost/'])(
    '%j has no href and no handler, so it cannot act or navigate', (href) => {
      const el = link(href)
      expect(el.props.href).toBeUndefined()
      expect(el.props.onClick).toBeUndefined()
      expect(el.props.onKeyDown).toBeUndefined()
    },
  )

  it('a file link in a preview with no file location shows a notice', () => {
    link('./other.md', { from: null }).props.onClick(click())
    expect(store.setTabNotice).toHaveBeenCalledWith('This preview has no file location, so its file links do not open')
    expect(store.openFile).not.toHaveBeenCalled()
  })
})
