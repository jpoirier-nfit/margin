import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { previewPathParts } from '../lib/previewPath'

vi.mock('../lib/api', () => ({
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

type El = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}

let s: typeof import('../lib/store')
let PreviewPath: typeof import('./PreviewPath').PreviewPath

beforeEach(async () => {
  vi.resetModules()
  s = await import('../lib/store')
  PreviewPath = (await import('./PreviewPath')).PreviewPath
  await s.setRoot('/a')
})

const FILE = '/a/docs/guides/plan.md'
const links = () => elements(PreviewPath({ path: FILE, root: '/a' })).filter((e) => e.type === 'button')
const click = (label: string) => (links().find((b) => b.props.children === label)!.props.onClick as () => void)()

describe('the path above the preview', () => {
  it('reads as the full path, with the root, its folders and the file as links and the folders above the root as text', () => {
    expect(previewPathParts('/Users/x/a/b.md', '/Users/x/a').map((p) => [p.label, p.link, p.dir])).toEqual([
      ['Users', false, true], ['x', false, true], ['a', true, true], ['b.md', true, false],
    ])
    expect(previewPathParts('/b.md', null).map((p) => p.link)).toEqual([false])
    const html = renderToStaticMarkup(PreviewPath({ path: FILE, root: '/a' }))
    expect(html.replace(/<[^>]+>/g, '')).toBe(FILE)
    expect(links().map((b) => b.props.children)).toEqual(['a', 'docs', 'guides', 'plan.md'])
  })

  it('a click on the file opens the folders above it in the tree, puts the cursor on it and asks for it in view', () => {
    s.openFile('/a/other.md', true)
    click('plan.md')
    const app = s.getApp()
    expect(app.expanded).toEqual(expect.arrayContaining(['/a/docs', '/a/docs/guides']))
    expect(app.expanded).not.toContain(FILE)
    expect([app.cursor, app.revealTo]).toEqual([FILE, FILE])
    expect(app.selected).toBe('/a/other.md') // the shown file and the tabs stay
    s.clearRevealTo()
    expect(s.getApp().revealTo).toBeNull()
  })

  it('a click on a folder shows that folder, opened; a path outside the root changes nothing', () => {
    click('docs')
    expect(s.getApp().expanded).toContain('/a/docs')
    expect(s.getApp().expanded).not.toContain('/a/docs/guides')
    expect(s.getApp().cursor).toBe('/a/docs')
    expect(s.revealInTree('/elsewhere/x.md')).toBe(false)
    expect(s.getApp().cursor).toBe('/a/docs')
  })
})
