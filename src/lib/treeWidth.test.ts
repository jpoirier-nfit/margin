import { describe, expect, it } from 'vitest'
import type { DockviewApi } from 'dockview-react'
import { keepTreeWidth } from './treeWidth'

type Reason = 'geometry' | 'structure' | 'activePanel'

/** The Files group and a layout-change event, as much as keepTreeWidth reads. */
function fakeDock() {
  const group = {
    width: 280,
    location: 'grid' as 'grid' | 'floating',
    sets: [] as number[],
  }
  let listener: ((e: { reasons: ReadonlySet<Reason> }) => void) | undefined
  const api = {
    maximized: false,
    getPanel: (id: string) =>
      id === 'tree'
        ? {
            group: {
              get width() { return group.width },
              api: {
                location: { type: group.location },
                setSize: ({ width }: { width: number }) => {
                  group.sets.push(width)
                  group.width = width
                },
              },
            },
          }
        : undefined,
    hasMaximizedGroup: () => api.maximized,
    onDidLayoutChange: (l: typeof listener) => {
      listener = l
      return { dispose: () => undefined }
    },
  }
  keepTreeWidth(api as unknown as DockviewApi)
  const fire = (...reasons: Reason[]) => listener?.({ reasons: new Set(reasons) })
  return { api, group, fire }
}

describe('the Files column width', () => {
  it('is put back to the width the owner dragged it to when a split pane opens and closes', () => {
    const { group, fire } = fakeDock()
    group.width = 412 // a sash drag
    fire('geometry')
    group.width = 300 // dockview evens out the columns as a split pane's group is added
    fire('structure', 'geometry')
    expect(group.width).toBe(412)
    fire('geometry') // the setSize's own layout change
    group.width = 350 // and again as it closes
    fire('structure')
    expect(group.width).toBe(412)
    expect(group.sets).toEqual([412, 412])
  })

  it('follows a later drag and leaves the width alone when nothing moved it', () => {
    const { group, fire } = fakeDock()
    fire('geometry')
    group.width = 520
    fire('geometry')
    fire('structure', 'activePanel')
    expect(group.width).toBe(520)
    expect(group.sets).toEqual([])
  })

  it('does not note a width while a group is maximized or Files floats', () => {
    const { api, group, fire } = fakeDock()
    fire('geometry')
    api.maximized = true
    group.width = 0
    fire('geometry')
    api.maximized = false
    group.width = 200
    fire('structure')
    expect(group.width).toBe(280)
    group.location = 'floating'
    group.width = 600
    fire('structure')
    expect(group.sets).toEqual([280])
  })
})
