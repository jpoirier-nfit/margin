import { openSplitPane } from './dock'
import type { Box } from './dockLayout'
import { MAX_SPLIT_PANES } from './panes'
import { setTabNotice } from './store'

export type SplitZone = 'right' | 'below'

/** How far in from the right or bottom edge of the preview a dropped tab splits it, as a share of its size. */
const EDGE = 0.4

/** Where a tab dropped at `x`, `y` splits the preview, whose area under the tab strip is `area`: near its right or
 *  bottom edge, whichever is nearer. Null in the rest of it and outside it. */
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

/** The owner dropped the tab of `path` on `zone`: its file opens in a split pane of the owner's; the tab stays. False
 *  when no pane shows it. */
export function splitTab(path: string, zone: SplitZone): boolean {
  const result = openSplitPane(path, zone, false, true)
  if (result === 'full') setTabNotice(`Margin shows at most ${MAX_SPLIT_PANES} split panes; close one first.`)
  return result === 'opened' || result === 'shown'
}
