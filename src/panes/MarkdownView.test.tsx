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

  it('a javascript: link is emptied before it renders', () => {
    const html = render('[j](javascript:alert(1)) [d](data:text/html,x)')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:')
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

  it('footnote links and their targets share the same prefix', () => {
    const html = render('Text[^1]\n\n[^1]: Note')
    expect(html).toContain('id="user-content-fn-1"')
    expect(html).toMatch(/<a class="md-link"[^>]*title="#user-content-fn-1"/)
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

  it.each(['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'mailto:a@example.com', 'vscode://x', '#'])(
    '%j does nothing and does not navigate', async (href) => {
      const e = click()
      link(href).props.onClick(e)
      await settle()
      expect(e.preventDefault).toHaveBeenCalled()
      expect(opener.openUrl).not.toHaveBeenCalled()
      expect(store.openFile).not.toHaveBeenCalled()
      expect(store.setTabNotice).not.toHaveBeenCalled()
    },
  )

  it('a file link in a preview with no file location shows a notice', () => {
    link('./other.md', { from: null }).props.onClick(click())
    expect(store.setTabNotice).toHaveBeenCalledWith('This preview has no file location, so its file links do not open')
    expect(store.openFile).not.toHaveBeenCalled()
  })
})
