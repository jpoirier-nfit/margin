import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { crumbItems } from '../lib/crumbs'
import { Breadcrumb, CrumbBar, type CrumbBarProps } from './Breadcrumb'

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
  it('shows home as ~, each folder, and the root as text that is not a link', () => {
    const html = renderToStaticMarkup(<Breadcrumb root="/Users/alex/dev/margin" home={HOME} onGo={() => {}} onUp={() => {}} />)
    expect(html).toContain('aria-label="Folder path"')
    expect(html).toMatch(/<button[^>]*class="crumb"[^>]*title="\/Users\/alex"[^>]*>~<\/button>/)
    expect(html).toMatch(/<button[^>]*class="crumb"[^>]*>dev<\/button>/)
    expect(html).toMatch(/<span class="crumb current" aria-current="location"[^>]*>margin<\/span>/)
    expect(html).not.toMatch(/<button[^>]*>margin<\/button>/)
  })

  it('clicking a folder roots the pane at that folder', () => {
    const { props, tree } = bar('/Users/alex/dev/margin')
    const [homeCrumb, dev] = crumbButtons(tree)
    ;(dev.props.onClick as () => void)()
    ;(homeCrumb.props.onClick as () => void)()
    expect(props.onGo).toHaveBeenNthCalledWith(1, '/Users/alex/dev')
    expect(props.onGo).toHaveBeenNthCalledWith(2, HOME)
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
    expect(html).toMatch(/title="\/"[^>]*>\/<\/button>/)
    expect(html).toContain('>Volumes</button>')
    expect(html).not.toContain('>~<')
  })

  it('the up button goes up and is disabled at /', () => {
    const { props, tree } = bar('/Users/alex/dev')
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
      'Up to the parent folder', '~', '2 more folders', 'margin',
    ])
  })
})
