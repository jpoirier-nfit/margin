import { describe, expect, it } from 'vitest'
import { paneStatuses } from './panes'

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
