import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.mock('./lib/api', () => ({ api: {} }))

const { components } = await import('./paneComponents')
const { WebPane } = await import('./panes/WebPane')
const { SplitPane } = await import('./panes/SplitPane')

describe('dock components', () => {
  it('registers a component for every kind of pane, web panes included', () => {
    expect(Object.keys(components).sort()).toEqual(['changes', 'git', 'recent', 'split', 'tree', 'viewer', 'web'])
    expect(components.web).toBe(WebPane)
    expect(components.split).toBe(SplitPane)
  })
})
