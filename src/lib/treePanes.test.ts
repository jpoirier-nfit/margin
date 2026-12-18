import { describe, expect, it } from 'vitest'
import { homeForm, MAX_TITLE, treePaneTitle, treePaneTitles, blankView, foldersBetween, switchPane, viewOfPane, withFolders, withoutPane } from './treePanes'

describe('foldersBetween', () => {
  it('lists the folders from the root down to the file, root excluded', () => {
    expect(foldersBetween('/r', '/r/a/b/f.md')).toEqual(['/r/a', '/r/a/b'])
  })

  it('is empty for a direct child, the root itself and a path outside the root', () => {
    expect(foldersBetween('/r', '/r/f.md')).toEqual([])
    expect(foldersBetween('/r', '/r')).toEqual([])
    expect(foldersBetween('/r', '/rx/a/f.md')).toEqual([])
  })
})

describe('withFolders', () => {
  it('adds only the folders that are not open yet', () => {
    expect(withFolders(['/r/a'], ['/r/a', '/r/b'])).toEqual(['/r/a', '/r/b'])
  })
})

describe('pane views', () => {
  const live = { ...blankView([], '/a'), expanded: ['/a/x'] }
  const other = { ...blankView([], '/b'), expanded: ['/b/y'] }

  it('reads the active pane from the live view and the others from storage', () => {
    expect(viewOfPane(live, 'tree', { 'tree:2': other }, 'tree', []).root).toBe('/a')
    expect(viewOfPane(live, 'tree', { 'tree:2': other }, 'tree:2', []).root).toBe('/b')
  })

  it('shows a blank view for a pane with no stored view', () => {
    expect(viewOfPane(live, 'tree', {}, 'tree:9', ['/r']).recents).toEqual(['/r'])
  })

  it('stashes the live view and takes the target out of storage', () => {
    const out = switchPane(live, 'tree', { 'tree:2': other }, 'tree:2', blankView([]))
    expect(out.view).toBe(other)
    expect(out.panes).toEqual({ tree: live })
  })

  it('uses the fresh view for a pane that has none', () => {
    const fresh = blankView([], '/c')
    expect(switchPane(live, 'tree', {}, 'tree:2', fresh).view).toBe(fresh)
  })

  it('removes a pane without touching the others', () => {
    expect(withoutPane({ a: live, b: other }, 'a')).toEqual({ b: other })
  })
})

const HOME = '/Users/demo'

describe('homeForm', () => {
  it.each([
    ['/Users/demo', '~'],
    ['/Users/demo/dev', '~/dev'],
    ['/Users/demo2', '/Users/demo2'],
    ['/Users/demo2/dev', '/Users/demo2/dev'],
    ['/Users', '/Users'],
    ['/tmp', '/tmp'],
  ])('shows %s as %s', (path, shown) => expect(homeForm(path, HOME)).toBe(shown))

  it('leaves every path alone while home is unknown, empty or the disk root', () => {
    for (const home of [null, '', '/']) expect(homeForm('/Users/demo/dev', home)).toBe('/Users/demo/dev')
  })

  it('accepts a home given with a trailing slash', () => {
    expect(homeForm('/Users/demo/dev', '/Users/demo/')).toBe('~/dev')
  })
})

describe('treePaneTitle', () => {
  it.each([
    ['home itself', '/Users/demo', '~'],
    ['home with a trailing slash', '/Users/demo/', '~'],
    ['a folder under home', '/Users/demo/dev', '~/dev'],
    ['a deeper folder under home', '/Users/demo/dev/personal/margin', '~/dev/personal/margin'],
    ['a trailing slash', '/Users/demo/dev/', '~/dev'],
    ['a path that only starts with the home text', '/Users/demo2/dev', '/Users/demo2/dev'],
    ['a volume outside home', '/Volumes/Work/shared', '/Volumes/Work/shared'],
    ['/tmp', '/tmp', '/tmp'],
    ['the disk root', '/', '/'],
    ['slashes only', '///', '/'],
    ['unicode names', '/Users/demo/dev/caf\u00e9/\u65e5\u672c', '~/dev/caf\u00e9/\u65e5\u672c'],
    ['no root', null, 'Files'],
    ['an empty root', '', 'Files'],
  ])('titles %s', (_what, root, title) => expect(treePaneTitle(root, HOME)).toBe(title))

  it.each([
    ['keeps the head and the last folder', '/Users/demo/dev/worktrees/margin/files-header', '~/dev/\u2026/files-header'],
    ['keeps the head and the last folder of a deep path', '/Users/demo/dev/acme/infra/gh-actions/.github/workflows', '~/dev/\u2026/workflows'],
    ['drops the first folder when that is still too long', '/Users/demo/dev/worktrees/margin/feat-files-header-titles', '~/\u2026/feat-files-header-titles'],
    ['shortens a path outside home the same way', '/Volumes/Archive/projects/2026/clients/final-reports', '/Volumes/\u2026/final-reports'],
  ])('%s', (_what, root, title) => {
    expect(treePaneTitle(root, HOME)).toBe(title)
    expect([...title].length).toBeLessThanOrEqual(MAX_TITLE)
  })

  it('cuts a last folder too long on its own in its middle, keeping both ends', () => {
    const title = treePaneTitle('/Users/demo/dev/worktrees/margin/feat-files-header-path-titles-and-more', HOME)
    expect(title.startsWith('~/\u2026/feat-files')).toBe(true)
    expect(title.endsWith('and-more')).toBe(true)
    expect(title.slice(4)).toContain('\u2026')
    expect([...title].length).toBe(MAX_TITLE)
  })

  it('cuts by characters, never through one', () => {
    const name = '\u{1D4B3}'.repeat(40)
    const title = treePaneTitle(`/data/${name}`, HOME)
    expect([...title].length).toBe(MAX_TITLE)
    expect([...title].every((c) => c === '/' || c === 'd' || c === 'a' || c === 't' || c === '\u2026' || c === '\u{1D4B3}')).toBe(true)
  })

  it('does not count a short path as long because of multi-byte characters', () => {
    const root = `/Users/demo/${'\u00e9'.repeat(27)}`
    expect(treePaneTitle(root, HOME)).toBe(`~/${'\u00e9'.repeat(27)}`)
  })

  it('shows the full path while home is unknown', () => {
    expect(treePaneTitle('/Users/demo/dev', null)).toBe('/Users/demo/dev')
  })
})

describe('treePaneTitles', () => {
  it('titles each pane alone when the titles differ', () => {
    expect(treePaneTitles(['/Users/demo/dev', '/Users/demo/dev/personal/margin', null], HOME)).toEqual([
      '~/dev', '~/dev/personal/margin', 'Files',
    ])
  })

  it('needs nothing extra for short paths with the same last folder: the whole path shows', () => {
    expect(treePaneTitles(['/Users/demo/dev/personal/margin/src', '/Users/demo/dev/worktrees/margin/src'], HOME)).toEqual([
      '~/dev/personal/margin/src', '~/dev/worktrees/margin/src',
    ])
  })

  it('tells shortened paths with the same tail apart by the first folder where they differ', () => {
    const long = ['/Users/demo/dev/aaaa/personal/margin/source', '/Users/demo/dev/aaaa/worktrees/margin/source']
    expect(treePaneTitles(long, HOME)).toEqual(['~/\u2026/personal/margin/source', '~/\u2026/worktrees/margin/source'])
  })

  it('tells apart two long paths that shorten to the same title', () => {
    const roots = ['/Users/demo/dev/one/files-header', '/Users/demo/dev/two/files-header'].map((r) => r.replace('/dev/', '/dev/worktrees/margin/'))
    expect(treePaneTitle(roots[0], HOME)).toBe(treePaneTitle(roots[1], HOME))
    expect(treePaneTitles(roots, HOME)).toEqual(['~/\u2026/one/files-header', '~/\u2026/two/files-header'])
  })

  it('numbers the same root opened twice, from the second one on, trailing slash or not', () => {
    expect(treePaneTitles(['/Users/demo/dev', '/Users/demo/dev/', '/Users/demo/dev'], HOME)).toEqual(['~/dev', '~/dev (2)', '~/dev (3)'])
  })

  it('combines both: a repeated root keeps its told-apart title and gets a counter', () => {
    const a = '/Users/demo/a/src'
    const b = '/Users/demo/b/src'
    expect(treePaneTitles([a, b, a], HOME)).toEqual(['~/a/src', '~/b/src', '~/a/src (2)'])
  })

  it('tells home apart from a folder outside it with the same last name', () => {
    expect(treePaneTitles(['/Users/demo/x', '/x'], HOME)).toEqual(['~/x', '/x'])
    expect(treePaneTitles(['/a/x', '/b/x'], HOME)).toEqual(['/a/x', '/b/x'])
  })

  it('leaves panes with no root as Files, however many', () => {
    expect(treePaneTitles([null, null], HOME)).toEqual(['Files', 'Files'])
  })
})

describe('titles with a home of "/"', () => {
  it('never shows the disk root or anything under it as ~', () => {
    expect(homeForm('/', '/')).toBe('/')
    expect(treePaneTitle('/', '/')).toBe('/')
    expect(treePaneTitle('/tmp', '/')).toBe('/tmp')
  })
})

describe('told-apart titles stay short', () => {
  it('cuts a told-apart title longer than MAX_TITLE in its middle and keeps the folder that differs', () => {
    const roots = [
      '/Users/demo/dev/worktrees/a-rather-long-branch-name-one/margin/src/components',
      '/Users/demo/dev/worktrees/a-rather-long-branch-name-two/margin/src/components',
    ]
    const titles = treePaneTitles(roots, HOME)
    for (const t of titles) expect([...t].length).toBeLessThanOrEqual(MAX_TITLE)
    expect(titles[0]).not.toBe(titles[1])
    expect(titles[0].endsWith('components')).toBe(true)
  })
})

describe('counters', () => {
  const long = (mid: string) => `/Users/demo/a-very-long-folder-name-${mid}-that-goes-on-and-on`

  it('tell apart long roots that differ only in the part the cut removes, within MAX_TITLE', () => {
    const roots = [long('one'), long('two')]
    expect(treePaneTitle(roots[0], HOME)).toBe(treePaneTitle(roots[1], HOME))
    const titles = treePaneTitles(roots, HOME)
    expect(titles[0]).not.toContain('(')
    expect(titles[1].endsWith(' (2)')).toBe(true)
    expect(titles[0]).not.toBe(titles[1])
    for (const t of titles) expect([...t].length).toBeLessThanOrEqual(MAX_TITLE)
  })

  it('leave room for themselves on a long root opened again', () => {
    const titles = treePaneTitles([long('one'), long('one'), long('one')], HOME)
    expect(titles[1].endsWith(' (2)')).toBe(true)
    expect(titles[2].endsWith(' (3)')).toBe(true)
    for (const t of titles) expect([...t].length).toBe(MAX_TITLE)
  })
})

describe('treePaneTitles answers', () => {
  it('are copies: changing one does not change the next answer for the same roots', () => {
    const first = treePaneTitles(['/Users/demo/dev'], HOME)
    first[0] = 'changed'
    expect(treePaneTitles(['/Users/demo/dev'], HOME)).toEqual(['~/dev'])
  })

  it('follow a change of home for the same roots', () => {
    expect(treePaneTitles(['/Users/demo/dev'], null)).toEqual(['/Users/demo/dev'])
    expect(treePaneTitles(['/Users/demo/dev'], HOME)).toEqual(['~/dev'])
  })
})
