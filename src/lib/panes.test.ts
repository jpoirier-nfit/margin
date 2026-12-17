import { describe, expect, it } from 'vitest'
import { homePosition, isCollapsed, isTreePane, nextTreePaneId, paneStatuses, savedTreePanes, withoutPanels } from './panes'

describe('paneStatuses', () => {
  it('lists every pane in order and marks the closed ones', () => {
    expect(paneStatuses(['tree', 'viewer', 'git'], ['git', 'tree'])).toEqual([
      { id: 'tree', open: true },
      { id: 'viewer', open: false },
      { id: 'git', open: true },
    ])
  })

  it('marks all closed when the dock is empty', () => {
    expect(paneStatuses(['tree'], []).every((p) => !p.open)).toBe(true)
  })
})

const leaf = (views: string[], activeView: string) => ({ type: 'leaf', data: { views, activeView, id: 'g' }, size: 1 })
const saved = (groups: ReturnType<typeof leaf>[]) => ({
  grid: { root: { type: 'branch', data: groups, size: 1 } },
  panels: Object.fromEntries(groups.flatMap((g) => g.data.views).map((id) => [id, { id }])),
  activeGroup: 'g',
})

describe('withoutPanels', () => {
  it('drops a stale panel from its group and the panel table', () => {
    const out = withoutPanels(saved([leaf(['tree', 'search'], 'search'), leaf(['viewer'], 'viewer')]), ['search']) as ReturnType<typeof saved>
    expect(out.grid.root.data[0].data.views).toEqual(['tree'])
    expect(out.grid.root.data[0].data.activeView).toBe('tree')
    expect(Object.keys(out.panels)).toEqual(['tree', 'viewer'])
  })

  it('leaves a layout without the panel unchanged', () => {
    const layout = saved([leaf(['tree'], 'tree')])
    expect(withoutPanels(layout, ['search'])).toEqual(layout)
  })

  it('returns null when the panel was alone in its group', () => {
    expect(withoutPanels(saved([leaf(['tree'], 'tree'), leaf(['search'], 'search')]), ['search'])).toBeNull()
  })

  it('does not modify its input', () => {
    const layout = saved([leaf(['tree', 'search'], 'search')])
    withoutPanels(layout, ['search'])
    expect(layout.grid.root.data[0].data.views).toEqual(['tree', 'search'])
  })
})

const ALL = ['tree', 'viewer', 'recent', 'git', 'changes']
const without = (...closed: string[]) => ALL.filter((id) => !closed.includes(id))

describe('homePosition', () => {
  it('puts a reopened Preview to the right of Files, never as a tab in its group', () => {
    expect(homePosition('viewer', without('viewer'))).toEqual({ referencePanel: 'tree', direction: 'right' })
  })

  it('follows the default layout for every pane', () => {
    expect(homePosition('recent', ['tree', 'viewer'])).toEqual({ referencePanel: 'viewer', direction: 'right' })
    expect(homePosition('git', ['tree', 'viewer', 'recent'])).toEqual({ referencePanel: 'recent', direction: 'within' })
    expect(homePosition('changes', without('changes'))).toEqual({ referencePanel: 'recent', direction: 'below' })
    expect(homePosition('tree', without('tree'))).toEqual({ referencePanel: 'viewer', direction: 'left' })
  })

  it('has no position for the first pane of an empty dock', () => {
    expect(homePosition('tree', [])).toBeUndefined()
  })

  it('falls back to a nearby pane when the reference is closed', () => {
    expect(homePosition('viewer', ['recent', 'git'])).toEqual({ referencePanel: 'recent', direction: 'left' })
    expect(homePosition('git', ['viewer', 'changes'])).toEqual({ referencePanel: 'changes', direction: 'within' })
    expect(homePosition('changes', ['tree', 'viewer'])).toEqual({ referencePanel: 'viewer', direction: 'right' })
  })

  it('falls back to the layout edge when no anchor is open', () => {
    expect(homePosition('tree', ['changes'])).toEqual({ direction: 'left' })
    expect(homePosition('viewer', ['changes'])).toEqual({ direction: 'right' })
  })

  it('adds another files pane as a tab of an open one', () => {
    expect(homePosition('tree:2', ALL)).toEqual({ referencePanel: 'tree', direction: 'within' })
    expect(homePosition('tree', ['tree:2', 'viewer'])).toEqual({ referencePanel: 'tree:2', direction: 'within' })
  })
})

describe('isCollapsed', () => {
  const layout = (groups: string[][]) => saved(groups.map((g) => leaf(g, g[0])))

  it('is false for the default arrangement', () => {
    expect(isCollapsed(layout([['tree'], ['viewer'], ['recent', 'git'], ['changes']]))).toBe(false)
  })

  it('is true when Files and Preview share a group', () => {
    expect(isCollapsed(layout([['tree', 'viewer'], ['recent', 'git']]))).toBe(true)
  })

  it('is true when Preview is stacked with the side panes', () => {
    expect(isCollapsed(layout([['tree'], ['viewer', 'recent']]))).toBe(true)
  })

  it('allows several files panes as tabs of one group', () => {
    expect(isCollapsed(layout([['tree', 'tree:2'], ['viewer']]))).toBe(false)
  })

  it('is false for a layout with no grid', () => {
    expect(isCollapsed({})).toBe(false)
  })
})

describe('files pane ids', () => {
  it('recognises the first and extra files panes only', () => {
    expect(['tree', 'tree:2', 'tree:x', 'viewer'].map(isTreePane)).toEqual([true, true, false, false])
  })

  it('numbers the next pane above the highest in use', () => {
    expect(nextTreePaneId(['tree'])).toBe('tree:2')
    expect(nextTreePaneId(['tree', 'tree:2', 'tree:5'])).toBe('tree:6')
  })

  it('lists the extra files panes of a saved layout', () => {
    expect(savedTreePanes(saved([leaf(['tree', 'tree:3'], 'tree'), leaf(['viewer'], 'viewer')]))).toEqual(['tree:3'])
  })
})

describe('floating groups in a saved layout', () => {
  const position = { left: 40, top: 60, width: 320, height: 240 }
  const withFloating = (...floating: object[]) => ({ ...saved([leaf(['tree'], 'tree'), leaf(['viewer'], 'viewer')]), floatingGroups: floating })
  const float = (views: string[]) => ({ data: { views, activeView: views[0], id: `f-${views[0]}` }, position })

  it('keeps a floating group and its position when stripping a removed pane elsewhere', () => {
    const out = withoutPanels(withFloating(float(['git'])), ['search']) as ReturnType<typeof withFloating>
    expect(out.floatingGroups).toEqual([float(['git'])])
  })

  it('strips a removed pane from a floating group and keeps the group', () => {
    const out = withoutPanels(withFloating(float(['git', 'search'])), ['search']) as ReturnType<typeof withFloating>
    expect((out.floatingGroups[0] as ReturnType<typeof float>).data.views).toEqual(['git'])
  })

  it('drops a floating window that only held a removed pane, without discarding the layout', () => {
    const out = withoutPanels(withFloating(float(['search']), float(['git'])), ['search']) as ReturnType<typeof withFloating>
    expect(out.floatingGroups).toEqual([float(['git'])])
  })

  it('strips panes from the nested grid of a floating window', () => {
    const nested = { grid: { root: { type: 'branch', data: [leaf(['git', 'search'], 'search'), leaf(['changes'], 'changes')] } }, position }
    const out = withoutPanels(withFloating(nested), ['search']) as { floatingGroups: (typeof nested)[] }
    expect(out.floatingGroups[0].grid.root.data[0].data.views).toEqual(['git'])
  })

  it('is not collapsed by a floating group mixing pane kinds', () => {
    expect(isCollapsed(withFloating(float(['git', 'viewer'])))).toBe(false)
  })

  it('lists extra files panes that are floating', () => {
    expect(savedTreePanes(withFloating(float(['tree:2'])))).toEqual(['tree:2'])
  })
})
