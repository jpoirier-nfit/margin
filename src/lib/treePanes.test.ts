import { describe, expect, it } from 'vitest'
import { treePaneTitle, blankView, foldersBetween, switchPane, viewOfPane, withFolders, withoutPane } from './treePanes'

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

describe('treePaneTitle', () => {
  it.each([
    ['/Users/demo/product', 'product'],
    ['/Users/demo/cognitor/', 'cognitor'],
    ['/', '/'],
    [null, 'Files'],
    ['', 'Files'],
  ])('titles %s as %s', (root, title) => expect(treePaneTitle(root)).toBe(title))
})
