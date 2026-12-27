import type { DockviewApi, DockviewWillDropEvent } from 'dockview-react'
import { openSplitPane, splitPath } from './dock'
import type { Box } from './dockLayout'
import { isSplitPane, MAX_SPLIT_PANES, PREVIEW_PANE } from './panes'
import { getApp, moveFileTabOut, openFile, setTabNotice } from './store'
import { isUnder } from './tabs'

export type SplitZone = 'right' | 'below'

/** How far in from the right or bottom edge of the preview a dropped tab splits it, as a share of its size: the half
 *  the new pane takes. */
const EDGE = 0.5

/** Where a tab dropped at `x`, `y` splits the preview, whose area under the tab strip is `area`: in its right or
 *  bottom half, whichever edge is nearer. Null in the top left quarter and outside it. */
export function splitZone(x: number, y: number, area: Box): SplitZone | null {
  const right = (area.left + area.width - x) / area.width
  const below = (area.top + area.height - y) / area.height
  if (!(right >= 0 && right <= 1 && below >= 0 && below <= 1)) return null
  if (Math.min(right, below) > EDGE) return null
  return right <= below ? 'right' : 'below'
}

/** The half of `area` the new pane takes, drawn while the tab is over `zone`. */
export const zoneBox = (zone: SplitZone, area: Box): Box =>
  zone === 'right'
    ? { ...area, left: area.left + area.width / 2, width: area.width / 2 }
    : { ...area, top: area.top + area.height / 2, height: area.height / 2 }

/** Opens `path` in a split pane of the owner's and leaves its tab, if any, where it is: an Option-drop, and Reopen
 *  Closed Tab. False when no pane shows it. */
export function splitTab(path: string, zone: SplitZone): boolean {
  const result = openSplitPane(path, zone, false, true)
  if (result === 'full') setTabNotice(`Margin shows at most ${MAX_SPLIT_PANES} split panes; close one first.`)
  return result === 'opened' || result === 'shown'
}

/** The owner dropped the tab of `path` on `zone`: its file moves to a split pane, and the tab goes once a pane shows it. */
export const moveTabToSplit = (path: string, zone: SplitZone): Promise<boolean> => moveFileTabOut(path, () => splitTab(path, zone))

/** Whether a drop landed on the preview's file tabs. They sit at the top of the pane's content, where dockview reads a
 *  drop as one on the pane's top edge. */
function onFileTabs(e: Pick<DockviewWillDropEvent, 'group' | 'nativeEvent'>): boolean {
  const strip = e.group?.element.querySelector('.doc-tabs-wrap')?.getBoundingClientRect()
  const { clientX: x, clientY: y } = e.nativeEvent
  return strip !== undefined && x >= strip.left && x <= strip.right && y >= strip.top && y <= strip.bottom
}

/**
 * Lets the owner drag a split pane's tab back: dropped on the preview's tab, its file tabs or its middle, the file is a
 * tab of the preview again and the split pane closes. When the tab cap refuses the file, the pane stays. Every other
 * drop (onto another pane, an edge, or along the same tab strip) is dockview's own move.
 */
export function bindTabReturn(api: Pick<DockviewApi, 'onWillDrop' | 'getPanel'>) {
  return api.onWillDrop((e) => {
    const data = e.getData()
    const panel = data?.panelId && isSplitPane(data.panelId) ? api.getPanel(data.panelId) : undefined
    if (!panel || !e.group?.panels.some((p) => p.id === PREVIEW_PANE)) return
    if (e.kind === 'content' ? e.position !== 'center' && !onFileTabs(e) : data?.groupId === e.group.id) return
    const path = splitPath(panel)
    const { root } = getApp()
    if (!path || !root || !isUnder(root, path)) return
    e.preventDefault()
    openFile(path, true)
    if (getApp().tabs.active !== path) return
    panel.api.close()
    api.getPanel(PREVIEW_PANE)?.api.setActive()
  })
}
