import { isTreePane } from './panes'

export interface Box {
  left: number
  top: number
  width: number
  height: number
}
export interface Size {
  width: number
  height: number
}

/** Pixels within which a dragged floating pane sticks to a window or pane edge. */
export const SNAP_DISTANCE = 12

/** Smallest size a pane keeps, so it never collapses to an unreadable sliver. */
export interface Minimums {
  minimumWidth: number
  minimumHeight: number
}

const MINIMUMS: Record<string, Minimums> = {
  tree: { minimumWidth: 180, minimumHeight: 120 },
  viewer: { minimumWidth: 320, minimumHeight: 160 },
  recent: { minimumWidth: 260, minimumHeight: 120 },
  git: { minimumWidth: 260, minimumHeight: 120 },
  changes: { minimumWidth: 260, minimumHeight: 120 },
}

export const minimumsFor = (id: string): Minimums => MINIMUMS[isTreePane(id) ? 'tree' : id] ?? { minimumWidth: 160, minimumHeight: 100 }

/** Keeps a box inside the container, shrinking it first when it is larger than the container. */
export function clampBox(box: Box, container: Size): Box {
  const width = Math.min(box.width, container.width)
  const height = Math.min(box.height, container.height)
  return {
    width,
    height,
    left: Math.min(Math.max(box.left, 0), container.width - width),
    top: Math.min(Math.max(box.top, 0), container.height - height),
  }
}

/** The offset that brings one of `edges` onto one of `targets`, or 0 when none is within `distance`. */
function snapOffset(edges: number[], targets: number[], distance: number): number {
  let best = 0
  let bestAbs = distance + 1
  for (const edge of edges)
    for (const target of targets) {
      const delta = target - edge
      if (Math.abs(delta) < bestAbs) {
        best = delta
        bestAbs = Math.abs(delta)
      }
    }
  return bestAbs <= distance ? best : 0
}

/** Moves `box` so its edges meet the window edges and the edges of `others`, when within `distance`. */
export function snapBox(box: Box, container: Size, others: readonly Box[], distance = SNAP_DISTANCE): { left: number; top: number } {
  const xs = [0, container.width, ...others.flatMap((o) => [o.left, o.left + o.width])]
  const ys = [0, container.height, ...others.flatMap((o) => [o.top, o.top + o.height])]
  return {
    left: box.left + snapOffset([box.left, box.left + box.width], xs, distance),
    top: box.top + snapOffset([box.top, box.top + box.height], ys, distance),
  }
}

/** Splits `total` evenly; a part never goes below its minimum, and the others share what is left. */
export function balanceSizes(total: number, minimums: readonly number[]): number[] {
  const sizes = [...minimums]
  let open = minimums.map((_, i) => i)
  let remaining = total
  while (open.length > 0) {
    const share = remaining / open.length
    const pinned = open.filter((i) => minimums[i] > share)
    if (pinned.length === 0) {
      open.forEach((i) => (sizes[i] = share))
      break
    }
    for (const i of pinned) remaining -= minimums[i]
    open = open.filter((i) => !pinned.includes(i))
  }
  const rounded = sizes.map(Math.round)
  const last = open.length > 0 ? open[open.length - 1] : -1
  const drift = total - rounded.reduce((a, b) => a + b, 0)
  if (last >= 0) rounded[last] += drift
  return rounded
}

interface GridNode {
  type: string
  data: unknown
  size?: number
}
type Axis = 'width' | 'height'

/** A resize that, applied top-down in order, balances a saved layout without moving any pane. */
export interface Resize {
  groupId: string
  axis: Axis
  size: number
}

const axisOf = (orientation: string): Axis => (orientation === 'HORIZONTAL' ? 'width' : 'height')
const flip = (orientation: string) => (orientation === 'HORIZONTAL' ? 'VERTICAL' : 'HORIZONTAL')
const firstGroup = (node: GridNode): string =>
  node.type === 'branch' ? firstGroup((node.data as GridNode[])[0]) : (node.data as { id: string }).id

/** Smallest extent of a node along `axis`; rows add their children's minimums, columns take the largest. */
function minimumAlong(node: GridNode, orientation: string, axis: Axis, minimumOf: (groupId: string, axis: Axis) => number): number {
  if (node.type !== 'branch') return minimumOf((node.data as { id: string }).id, axis)
  const mins = (node.data as GridNode[]).map((c) => minimumAlong(c, flip(orientation), axis, minimumOf))
  return axisOf(orientation) === axis ? mins.reduce((a, b) => a + b, 0) : Math.max(...mins)
}

/**
 * Resizes that give every sibling in every row and column an equal share, minimums permitting.
 * The last child of each branch takes the remainder, so it needs no resize of its own.
 */
export function balancePlan(layout: unknown, minimumOf: (groupId: string, axis: Axis) => number): Resize[] {
  const grid = (layout as { grid?: { root?: GridNode; orientation?: string } })?.grid
  if (!grid?.root) return []
  const plan: Resize[] = []
  const visit = (node: GridNode, orientation: string) => {
    if (node.type !== 'branch') return
    const children = node.data as GridNode[]
    const axis = axisOf(orientation)
    const total = children.reduce((sum, c) => sum + (c.size ?? 0), 0)
    const sizes = balanceSizes(total, children.map((c) => minimumAlong(c, flip(orientation), axis, minimumOf)))
    children.slice(0, -1).forEach((c, i) => plan.push({ groupId: firstGroup(c), axis, size: sizes[i] }))
    children.forEach((c) => visit(c, flip(orientation)))
  }
  visit(grid.root, grid.orientation ?? 'HORIZONTAL')
  return plan
}

/**
 * The group at the left edge of a saved layout when it shows `paneId`, else null: the whole layout must be columns
 * and its first column a single group. A pane that is floating, moved or alone in the dock has no left-edge group.
 */
export function leftEdgeGroup(layout: unknown, paneId: string): string | null {
  const grid = (layout as { grid?: { root?: GridNode; orientation?: string } })?.grid
  const root = grid?.root
  if (!root || root.type !== 'branch' || (grid.orientation ?? 'HORIZONTAL') !== 'HORIZONTAL') return null
  const first = (root.data as GridNode[])[0]
  if (!first || first.type === 'branch' || (root.data as GridNode[]).length < 2) return null
  const leaf = first.data as { id: string; views?: string[] }
  return leaf.views?.includes(paneId) ? leaf.id : null
}

/** Where the files pane's pinned width is kept between launches. */
export const TREE_WIDTH_KEY = 'margin.treeWidth.v1'

/** A saved files pane width, or null when there is none or it is not a finite width above 0; never below `minimum`. */
export function savedTreeWidth(raw: string | null, minimum: number): number | null {
  if (raw === null || raw.trim() === '') return null
  const width = Number(raw)
  return Number.isFinite(width) && width > 0 ? Math.max(width, minimum) : null
}

/** The files pane's pinned width, and the width it last settled at when a resize to the pin could not fit. */
export interface TreeWidth {
  pinned: number | null
  settled: number | null
}

/**
 * Keeps the left files pane at the width the owner set. `current` is its width now (null when it is not at the left
 * edge); `taking` says the owner set that width on purpose (a sash drag, Balance, Reset layout), so it becomes the
 * pin. Any other change gets `resizeTo` the pin, so the panes to its right absorb the difference; a resize the
 * minimums would not let fit is not retried until the width moves again.
 */
export function nextTreeWidth(state: TreeWidth, current: number | null, taking: boolean): { state: TreeWidth; resizeTo?: number } {
  if (current === null) return { state }
  if (taking || state.pinned === null) return { state: { pinned: current, settled: null } }
  if (Math.abs(current - state.pinned) <= 0.5) return { state: { pinned: state.pinned, settled: null } }
  if (state.settled !== null && Math.abs(current - state.settled) <= 0.5) return { state }
  return { state, resizeTo: state.pinned }
}
