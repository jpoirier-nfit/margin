import type { DockviewApi } from 'dockview-react'
import { TREE_PANE } from './panes'

type Api = Pick<DockviewApi, 'getPanel' | 'hasMaximizedGroup' | 'onDidLayoutChange'>

/**
 * Keeps the Files column at the width the owner last gave it. Dockview adds and removes a group with
 * `Sizing.Distribute`, which evens out every column of the row, Files included: so opening or closing a split pane,
 * a web pane or a pane beside the preview used to change the tree's width. Here the width is noted on every other
 * layout change (a sash drag, a window resize) and put back after a group is added or removed (`structure`).
 *
 * Two cases used to lose the owner's width for good:
 * - The panes to the right were at their minimums, so the put-back was cut short; the cut-short width then came back
 *   as a plain layout change and was noted as the owner's. Now the width the put-back left (`settled`) is not noted,
 *   so the next close puts the full width back.
 * - A pane opened or closed while a group was maximized or Files floated: the evened-out width was noted on the way
 *   back. Now the put-back waits (`owed`) until Files is in the grid and nothing is maximized.
 *
 * Call it once the layout is restored. `saved` is the owner's width from the last run: the layout may have been saved
 * with a cut-short one, so the width it was restored with is `settled`, not noted. Returns a reader of the owner's
 * width, to save for the next run.
 */
export function keepTreeWidth(api: Api, saved?: number): () => number | undefined {
  let width = saved
  let settled: number | undefined
  let owed = false
  const restored = api.getPanel(TREE_PANE)?.group
  if (restored && (restored.api.location.type !== 'grid' || api.hasMaximizedGroup())) owed = saved !== undefined
  else if (restored && restored.width > 0) {
    settled = restored.width
    width ??= settled
  }
  api.onDidLayoutChange(({ reasons }) => {
    const group = api.getPanel(TREE_PANE)?.group
    if (!group) return
    if (group.api.location.type !== 'grid' || api.hasMaximizedGroup()) {
      if (reasons.has('structure')) owed = true
      return
    }
    if ((reasons.has('structure') || owed) && width !== undefined) {
      owed = false
      if (group.width !== width) group.api.setSize({ width })
      settled = group.width
      return
    }
    owed = false
    if (group.width === settled) return
    settled = undefined
    width = group.width
  })
  return () => width
}

/** The saved width, or undefined when there is none or it is not a width. */
export function parseTreeWidth(raw: string | null): number | undefined {
  const width = Number(raw)
  return Number.isFinite(width) && width > 0 ? width : undefined
}
