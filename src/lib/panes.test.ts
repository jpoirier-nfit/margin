import { describe, expect, it } from 'vitest'
import { paneStatuses, withoutPanels } from './panes'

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
