import { describe, expect, it } from 'vitest'
import {
  homePosition, isBrokenLayout, isCloseablePane, isLockedPane, isSplitPane, isTreePane, missingLockedPanes, orderTreePanes, savedPanes, nextSplitPaneId,
  nextTreePaneId, paneStatuses, savedTreePanes, withoutPanels,
} from './panes'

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

const leaf = (views: string[], activeView: string) => ({ type: 'leaf', data: { views, activeView, id: `g-${views.join('+')}` }, size: 1 })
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

describe('isBrokenLayout', () => {
  const layout = (groups: string[][]) => saved(groups.map((g) => leaf(g, g[0])))
  /** What App does on launch: strip removed panes, then restore unless the layout is broken. */
  const restored = (stored: unknown) => {
    const out = withoutPanels(JSON.parse(JSON.stringify(stored)), ['search'])
    return out && !isBrokenLayout(out) ? out : null
  }

  it('is false for the default arrangement', () => {
    expect(isBrokenLayout(layout([['tree'], ['viewer'], ['recent', 'git'], ['changes']]))).toBe(false)
  })

  it('keeps a stack the user made: Files and Preview as tabs of one group', () => {
    expect(isBrokenLayout(layout([['tree', 'viewer'], ['recent', 'git']]))).toBe(false)
  })

  it('keeps Preview stacked with the side panes', () => {
    expect(isBrokenLayout(layout([['tree'], ['viewer', 'recent']]))).toBe(false)
  })

  it('a user-made stack survives a restart unchanged', () => {
    const stack = layout([['tree', 'viewer', 'changes'], ['recent', 'git']])
    expect(restored(stack)).toEqual(stack)
  })

  it('the screenshot case: closing Preview and reopening it gives Preview its own group again', () => {
    const reopened = homePosition('viewer', without('viewer'))
    expect(reopened).toEqual({ referencePanel: 'tree', direction: 'right' })
    expect(isBrokenLayout(layout([['tree'], ['viewer'], ['recent', 'git'], ['changes']]))).toBe(false)
  })

  it('allows several files panes as tabs of one group', () => {
    expect(isBrokenLayout(layout([['tree', 'tree:2'], ['viewer']]))).toBe(false)
  })

  it('is broken without a grid, panel table or docked pane', () => {
    expect(isBrokenLayout({})).toBe(true)
    expect(isBrokenLayout({ grid: layout([['tree']]).grid })).toBe(true)
    expect(isBrokenLayout(layout([]))).toBe(true)
  })

  it('is broken when a group is empty or has no size', () => {
    expect(isBrokenLayout(layout([['tree'], []]))).toBe(true)
    const zero = layout([['tree'], ['viewer']])
    zero.grid.root.data[1].size = 0
    expect(isBrokenLayout(zero)).toBe(true)
  })

  it('is broken when a group id or a pane appears twice', () => {
    const twice = layout([['tree'], ['viewer']])
    twice.grid.root.data[1].data.id = twice.grid.root.data[0].data.id
    expect(isBrokenLayout(twice)).toBe(true)
    expect(isBrokenLayout(layout([['tree', 'viewer'], ['viewer']]))).toBe(true)
  })

  it('is broken when a pane cannot be shown', () => {
    const missing = layout([['tree'], ['viewer']])
    delete (missing.panels as Record<string, unknown>).viewer
    expect(isBrokenLayout(missing)).toBe(true)
    expect(isBrokenLayout(layout([['tree'], ['mystery']]))).toBe(true)
    const wrongComponent = layout([['tree'], ['viewer']])
    ;(wrongComponent.panels as Record<string, unknown>).viewer = { id: 'viewer', contentComponent: 'mystery' }
    expect(isBrokenLayout(wrongComponent)).toBe(true)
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

  it('is not broken by a floating group mixing pane kinds', () => {
    const l = withFloating(float(['git', 'tree:2']))
    Object.assign(l.panels, { git: { id: 'git' }, 'tree:2': { id: 'tree:2' } })
    expect(isBrokenLayout(l)).toBe(false)
    expect(isBrokenLayout(withFloating(float(['viewer'])))).toBe(true)
  })

  it('lists extra files panes that are floating', () => {
    expect(savedTreePanes(withFloating(float(['tree:2'])))).toEqual(['tree:2'])
  })
})

describe('locked panes', () => {
  it('locks Files and Preview and nothing else', () => {
    expect(['tree', 'viewer', 'recent', 'git', 'changes', 'tree:2'].filter(isLockedPane)).toEqual(['tree', 'viewer'])
  })

  it('gives a close button to extra files panes only', () => {
    expect(['tree', 'viewer', 'recent', 'git', 'changes', 'tree:2', 'tree:3'].filter(isCloseablePane)).toEqual(['tree:2', 'tree:3'])
  })

  it('lists the locked panes the dock lacks', () => {
    expect(missingLockedPanes(['recent', 'git'])).toEqual(['tree', 'viewer'])
    expect(missingLockedPanes(['tree', 'recent'])).toEqual(['viewer'])
    expect(missingLockedPanes(['tree', 'viewer', 'recent'])).toEqual([])
  })

  it('finds them missing in a saved layout where they were closed, and the layout is still loadable', () => {
    const layout = saved([leaf(['recent', 'git'], 'recent'), leaf(['changes'], 'changes')])
    expect(isBrokenLayout(layout)).toBe(false)
    expect(missingLockedPanes(savedPanes(layout))).toEqual(['tree', 'viewer'])
  })

  it('counts panes in floating windows as present', () => {
    const layout = { ...saved([leaf(['recent'], 'recent')]), floatingGroups: [{ data: { views: ['viewer'], activeView: 'viewer', id: 'f' }, position: {} }] }
    expect(missingLockedPanes(savedPanes(layout))).toEqual(['tree'])
  })

  it('places a restored locked pane at its home position beside what is open', () => {
    expect(homePosition('viewer', ['tree', 'recent'])).toEqual({ referencePanel: 'tree', direction: 'right' })
    expect(homePosition('tree', ['viewer', 'recent'])).toEqual({ referencePanel: 'viewer', direction: 'left' })
    expect(homePosition('viewer', ['git'])).toEqual({ referencePanel: 'git', direction: 'left' })
  })
})

describe('orderTreePanes', () => {
  it('keeps only files panes, the first one first and the rest by number', () => {
    expect(orderTreePanes(['viewer', 'tree:10', 'tree:3', 'recent', 'tree', 'tree:2'])).toEqual(['tree', 'tree:2', 'tree:3', 'tree:10'])
  })
})

describe('split panes', () => {
  it('are named split:<n>, numbered past the highest in use, closeable and placed right of the preview', () => {
    expect(['split:1', 'split:12'].every(isSplitPane)).toBe(true)
    expect(['split', 'split:', 'split:x', 'tree:2', 'viewer'].some(isSplitPane)).toBe(false)
    expect(nextSplitPaneId(['tree', 'viewer'])).toBe('split:1')
    expect(nextSplitPaneId(['split:1', 'split:4', 'tree:9'])).toBe('split:5')
    expect(isCloseablePane('split:2')).toBe(true)
    expect(homePosition('split:2', ['tree', 'viewer'])).toEqual({ referencePanel: 'viewer', direction: 'right' })
    expect(homePosition('split:2', ['tree'])).toEqual({ direction: 'right' })
  })

  it('survive a restart in a saved layout, and an unknown component still breaks it', () => {
    const layout = saved([leaf(['tree'], 'tree'), leaf(['viewer'], 'viewer'), leaf(['split:1'], 'split:1')])
    const panels = layout.panels as Record<string, Record<string, unknown>>
    panels['split:1'] = { id: 'split:1', contentComponent: 'split', params: { path: '/r/a.ts' } }
    expect(isBrokenLayout(layout)).toBe(false)
    panels['split:1'] = { id: 'split:1', contentComponent: 'splat' }
    expect(isBrokenLayout(layout)).toBe(true)
  })
})
