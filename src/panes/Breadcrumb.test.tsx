import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { crumbItems } from '../lib/crumbs'
import { Breadcrumb, CrumbBar, menuCloser, menuOpen, moveFocus, type CrumbBarProps } from './Breadcrumb'

const HOME = '/Users/alex'

type El = ReactElement<Record<string, unknown>>
/** Every element in a tree returned by a hook-free component, without rendering it. */
function elements(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}
const text = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(text).join('') : isValidElement<{ children?: ReactNode }>(node) ? text(node.props.children) : node == null || typeof node === 'boolean' ? '' : String(node)

function bar(root: string, over: Partial<CrumbBarProps> = {}) {
  const props: CrumbBarProps = {
    items: crumbItems(root, HOME),
    canGoUp: root !== '/',
    moreOpen: false,
    onGo: vi.fn(),
    onUp: vi.fn(),
    onToggleMore: vi.fn(),
    onCloseMore: vi.fn(),
    ...over,
  }
  return { props, tree: CrumbBar(props) }
}
const buttons = (tree: ReactNode) => elements(tree).filter((e) => e.type === 'button')
const crumbButtons = (tree: ReactNode) => buttons(tree).filter((b) => b.props.className === 'crumb')

describe('the breadcrumb', () => {
  it('shows home as ~ in text, each folder below it as a link, and the root as text', () => {
    const html = renderToStaticMarkup(<Breadcrumb root="/Users/alex/dev/margin" home={HOME} onGo={() => {}} onUp={() => {}} />)
    expect(html).toContain('aria-label="Folder path"')
    expect(html).toMatch(/<span class="crumb" title="\/Users\/alex: [^"]*">~<\/span>/)
    expect(html).not.toMatch(/<button[^>]*>~<\/button>/)
    expect(html).toMatch(/<button[^>]*class="crumb"[^>]*>dev<\/button>/)
    expect(html).toMatch(/<span class="crumb current" aria-current="location"[^>]*>margin<\/span>/)
    expect(html).not.toMatch(/<button[^>]*>margin<\/button>/)
  })

  it('clicking a folder roots the pane at that folder', () => {
    const { props, tree } = bar('/Users/alex/dev/personal/margin')
    const [dev, personal] = crumbButtons(tree)
    ;(dev.props.onClick as () => void)()
    ;(personal.props.onClick as () => void)()
    expect(props.onGo).toHaveBeenNthCalledWith(1, '/Users/alex/dev')
    expect(props.onGo).toHaveBeenNthCalledWith(2, '/Users/alex/dev/personal')
  })

  it('the current folder has no click handler and no button, at any depth', () => {
    for (const root of ['/', HOME, '/Users/alex/dev', '/Users/alex/a/b/c/d/e']) {
      const { props, tree } = bar(root)
      const current = elements(tree).filter((e) => e.props['aria-current'] === 'location')
      expect(current).toHaveLength(1)
      expect(current[0].type).toBe('span')
      expect(current[0].props.onClick).toBeUndefined()
      const last = root.replace(/\/$/, '').split('/').pop() || '/'
      expect(buttons(tree).some((b) => text(b.props.children as ReactNode) === (root === HOME ? '~' : last))).toBe(false)
      for (const b of crumbButtons(tree)) (b.props.onClick as () => void)()
      expect((props.onGo as ReturnType<typeof vi.fn>).mock.calls.flat()).not.toContain(root)
    }
  })

  it('outside home starts at the disk root', () => {
    const html = renderToStaticMarkup(<Breadcrumb root="/Volumes/Backup/photos" home={HOME} onGo={() => {}} onUp={() => {}} />)
    expect(html).toMatch(/<span class="crumb" title="\/: [^"]*">\/<\/span>/)
    expect(html).toMatch(/<span class="crumb" title="\/Volumes: [^"]*">Volumes<\/span>/)
    expect(html).toContain('>Backup</button>')
    expect(html).not.toContain('>~<')
  })

  it('the up button goes up and is disabled at /', () => {
    const { props, tree } = bar('/Users/alex/dev/margin')
    const upBtn = buttons(tree).find((b) => b.props.className === 'crumb-up')!
    expect(upBtn.props.disabled).toBe(false)
    expect(upBtn.props['aria-label']).toBe('Up to the parent folder')
    ;(upBtn.props.onClick as () => void)()
    expect(props.onUp).toHaveBeenCalledTimes(1)
    const atRoot = bar('/').tree
    expect(buttons(atRoot).find((b) => b.props.className === 'crumb-up')!.props.disabled).toBe(true)
  })

  it('a long path folds the middle into a ... button whose menu lists every hidden folder', () => {
    const root = '/Users/alex/dev/worktrees/margin/files'
    const closed = renderToStaticMarkup(<Breadcrumb root={root} home={HOME} onGo={() => {}} onUp={() => {}} />)
    expect(closed).toContain('aria-haspopup="menu"')
    expect(closed).toContain('aria-expanded="false"')
    expect(closed).toContain('aria-label="2 more folders"')
    expect(closed).not.toContain('role="menu"')

    const { props, tree } = bar(root, { moreOpen: true })
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('aria-expanded="true"')
    const items = buttons(tree).filter((b) => b.props.role === 'menuitem')
    expect(items.map((b) => b.props.title)).toEqual(['/Users/alex/dev', '/Users/alex/dev/worktrees'])
    ;(items[1].props.onClick as () => void)()
    expect(props.onGo).toHaveBeenCalledWith('/Users/alex/dev/worktrees')
  })

  it('every control a keyboard reaches is a labelled button in the arrow-key order', () => {
    const { tree } = bar('/Users/alex/dev/worktrees/margin/files')
    const nav = buttons(tree).filter((b) => 'data-crumb-nav' in b.props)
    expect(nav.map((b) => b.props['aria-label'] ?? text(b.props.children as ReactNode))).toEqual([
      'Up to the parent folder', '2 more folders', 'margin',
    ])
  })

  it.each(['/Users/alex/dev/margin', '/Users/alex', '/Users', '/', '/Volumes/Backup/photos', '/Users/alex2/a/b/c/d'])(
    'no folder at or above home, nor / or /Volumes, is a button or a working menu item (%s)', (root) => {
      const { props, tree } = bar(root, { moreOpen: true })
      for (const b of buttons(tree)) {
        if (b.props.disabled) continue
        ;(b.props.onClick as (() => void) | undefined)?.()
      }
      const reached = (props.onGo as ReturnType<typeof vi.fn>).mock.calls.flat() as string[]
      for (const p of reached) expect(['/', '/Volumes', '/Users', HOME].includes(p)).toBe(false)
      expect(reached).not.toContain(root)
    })

})

describe('the ... menu', () => {
  const root = '/Volumes/Backup/a/b/c'
  type Handler = (e: Record<string, unknown>) => void
  const menuOf = (tree: ReactNode) => elements(tree).find((e) => e.props.role === 'menu')!
  const wrapOf = (tree: ReactNode) => elements(tree).find((e) => e.props.className === 'crumb-more-wrap')!
  const keyEvent = (key: string, over: Record<string, unknown> = {}) => ({ key, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...over })

  it('lists a folder it cannot open as a disabled item', () => {
    const items = buttons(bar(root, { moreOpen: true }).tree).filter((b) => b.props.role === 'menuitem')
    expect(items.map((b) => [b.props.title === '/Volumes' || String(b.props.title).startsWith('/Volumes:'), b.props.disabled])).toEqual([
      [true, true], [false, false], [false, false],
    ])
  })

  it('Esc closes it and asks for focus back on the ... button, and stops there', () => {
    const { props, tree } = bar(root, { moreOpen: true })
    const e = keyEvent('Escape')
    ;(menuOf(tree).props.onKeyDown as Handler)(e)
    expect(props.onCloseMore).toHaveBeenCalledWith(true)
    expect(e.stopPropagation).toHaveBeenCalled()
  })

  it('keeps its keys from reaching the breadcrumb row and the pane', () => {
    const { tree } = bar(root, { moreOpen: true })
    const one = { disabled: false, focus: vi.fn() }
    vi.stubGlobal('document', { activeElement: one })
    const e = keyEvent('ArrowDown', { currentTarget: { querySelectorAll: () => [one] } })
    ;(menuOf(tree).props.onKeyDown as Handler)(e)
    expect(e.stopPropagation).toHaveBeenCalled()
  })

  it('closes when focus leaves it, not when focus moves inside it', () => {
    const { props, tree } = bar(root, { moreOpen: true })
    const onBlur = wrapOf(tree).props.onBlur as Handler
    onBlur({ currentTarget: { contains: () => true }, relatedTarget: {} })
    expect(props.onCloseMore).not.toHaveBeenCalled()
    onBlur({ currentTarget: { contains: () => false }, relatedTarget: null })
    expect(props.onCloseMore).toHaveBeenCalledWith(false)
  })

  it('a blur while closed does nothing', () => {
    const { props, tree } = bar(root)
    ;(wrapOf(tree).props.onBlur as Handler)({ currentTarget: { contains: () => false }, relatedTarget: null })
    expect(props.onCloseMore).not.toHaveBeenCalled()
  })

  it('is open only for the root it was opened on, so a root change closes it', () => {
    expect(menuOpen('/a/b', '/a/b')).toBe(true)
    expect(menuOpen('/a/b', '/a')).toBe(false)
    expect(menuOpen(null, '/a/b')).toBe(false)
  })

  it('closing with refocus focuses the ... button; closing on blur does not', () => {
    const close = vi.fn()
    const more = { focus: vi.fn() }
    const closer = menuCloser(close, () => more as unknown as HTMLElement)
    closer(false)
    expect(more.focus).not.toHaveBeenCalled()
    closer(true)
    expect(close).toHaveBeenCalledTimes(2)
    expect(more.focus).toHaveBeenCalledTimes(1)
  })
})

describe('moveFocus', () => {
  const control = (disabled = false) => ({ disabled, focus: vi.fn() })
  it('arrows skip disabled controls', () => {
    const [a, off, c] = [control(), control(true), control()]
    vi.stubGlobal('document', { activeElement: a })
    const e = { key: 'ArrowRight', preventDefault: vi.fn(), currentTarget: { querySelectorAll: () => [a, off, c] } }
    expect(moveFocus(e as never, 'data-crumb-nav', 'row')).toBe(true)
    expect(off.focus).not.toHaveBeenCalled()
    expect(c.focus).toHaveBeenCalled()
    expect(e.preventDefault).toHaveBeenCalled()
  })

  it('a key that does not move focus is left alone', () => {
    const a = control()
    vi.stubGlobal('document', { activeElement: a })
    const e = { key: 'Enter', preventDefault: vi.fn(), currentTarget: { querySelectorAll: () => [a] } }
    expect(moveFocus(e as never, 'data-crumb-nav', 'row')).toBe(false)
    expect(e.preventDefault).not.toHaveBeenCalled()
  })
})
