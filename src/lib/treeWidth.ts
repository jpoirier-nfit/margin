import type { DockviewApi } from 'dockview-react'
import { TREE_PANE } from './panes'

type Api = Pick<DockviewApi, 'getPanel' | 'hasMaximizedGroup' | 'onDidLayoutChange'>

/**
 * Keeps the Files column at the width the owner last gave it. Dockview adds and removes a group with
 * `Sizing.Distribute`, which evens out every column of the row, Files included: so opening or closing a split pane,
 * a web pane or a pane beside the preview used to change the tree's width. Here the width is noted on every other
 * layout change (a sash drag, a window resize) and put back after a group is added or removed (`structure`).
 */
export function keepTreeWidth(api: Api) {
  let width: number | undefined
  return api.onDidLayoutChange(({ reasons }) => {
    const group = api.getPanel(TREE_PANE)?.group
    if (!group || group.api.location.type !== 'grid' || api.hasMaximizedGroup()) return
    if (reasons.has('structure') && width !== undefined) {
      if (group.width !== width) group.api.setSize({ width })
      return
    }
    width = group.width
  })
}
