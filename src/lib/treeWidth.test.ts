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
    /** The widest the panes to the right let Files be, as dockview's minimums would. */
    max: Infinity,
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
                  group.width = Math.min(width, group.max)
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

  it('stays put across tabs and a split pane opening and closing', () => {
    const { group, fire } = fakeDock()
    group.width = 390 // the owner's drag
    fire('geometry')
    fire('structure', 'activePanel') // a preview tab opens
    group.width = 310 // a split pane's group is added beside the preview
    fire('structure', 'geometry')
    fire('geometry')
    fire('structure', 'activePanel') // a tab in the split pane closes
    group.width = 330 // the split pane closes and its group goes
    fire('structure', 'geometry')
    fire('geometry')
    fire('structure', 'activePanel') // the preview tab closes
    expect(group.width).toBe(390)
    expect(group.sets).toEqual([390, 390])
  })

  it('puts the full width back after a put-back the panes to the right cut short', () => {
    const { group, fire } = fakeDock()
    group.width = 460
    fire('geometry')
    group.max = 380 // a split pane opens and the panes to its right are at their minimums
    group.width = 300
    fire('structure', 'geometry')
    expect(group.width).toBe(380)
    fire('geometry') // the cut-short put-back's own change is not the owner's width
    fire('activePanel')
    group.max = Infinity
    group.width = 350 // the split pane closes
    fire('structure', 'geometry')
    expect(group.width).toBe(460)
    expect(group.sets).toEqual([460, 460])
  })

  it('puts the width back once a group is no longer maximized when a pane closed meanwhile', () => {
    const { api, group, fire } = fakeDock()
    group.width = 400
    fire('geometry')
    api.maximized = true
    fire('geometry')
    fire('structure') // a split pane closes while the preview is maximized
    api.maximized = false
    group.width = 320 // the evened-out width shows when the maximize ends
    fire('geometry')
    expect(group.width).toBe(400)
    expect(group.sets).toEqual([400])
  })

  it('still follows a drag after a cut-short put-back', () => {
    const { group, fire } = fakeDock()
    fire('geometry')
    group.max = 250
    group.width = 200
    fire('structure')
    expect(group.width).toBe(250)
    group.max = Infinity
    group.width = 240 // the owner drags it narrower
    fire('geometry')
    group.width = 300
    fire('structure')
    expect(group.width).toBe(240)
  })
})
