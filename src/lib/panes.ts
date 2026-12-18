export interface PaneStatus<Id extends string = string> {
  id: Id
  open: boolean
}

/** Every known pane in order, marked open when the dock currently holds it. */
export const paneStatuses = <Id extends string>(all: readonly Id[], openIds: readonly string[]): PaneStatus<Id>[] =>
  all.map((id) => ({ id, open: openIds.includes(id) }))

interface GridNode {
  type: string
  data: unknown
}

interface SavedGroup {
  views: string[]
  activeView?: string
}

interface SavedLayout {
  grid?: { root?: GridNode }
  panels?: Record<string, unknown>
  /** A floating window holds one group (`data`) or a nested grid of groups. */
  floatingGroups?: { data?: SavedGroup; grid?: { root?: GridNode }; position?: unknown }[]
}

/** Every group of a floating window. */
const floatingLeaves = (f: NonNullable<SavedLayout['floatingGroups']>[number]): SavedGroup[] => {
  const out: SavedGroup[] = []
  const visit = (node: GridNode) => {
    if (node.type === 'branch') return (node.data as GridNode[]).forEach(visit)
    out.push(node.data as SavedGroup)
  }
  if (f.data) out.push(f.data)
  if (f.grid?.root) visit(f.grid.root)
  return out
}

/**
 * Removes `removed` panels from every group of a saved dockview layout, floating ones included.
 * Null when a docked group would be left empty; a floating window left empty is dropped.
 */
export function withoutPanels(layout: unknown, removed: readonly string[]): unknown | null {
  const saved = structuredClone(layout) as SavedLayout
  const panels = saved?.panels
  if (!panels) return layout
  const strip = (group: SavedGroup) => {
    group.views = group.views.filter((v) => !removed.includes(v))
    if (group.activeView && removed.includes(group.activeView)) group.activeView = group.views[0]
  }
  let emptied = false
  const visit = (node: GridNode) => {
    if (node.type === 'branch') return (node.data as GridNode[]).forEach(visit)
    const group = node.data as SavedGroup
    strip(group)
    if (group.views.length === 0) emptied = true
  }
  if (saved.grid?.root) visit(saved.grid.root)
  if (emptied) return null
  if (saved.floatingGroups)
    saved.floatingGroups = saved.floatingGroups.filter((f) => {
      const groups = floatingLeaves(f)
      groups.forEach(strip)
      return groups.some((g) => g.views.length > 0)
    })
  for (const id of removed) delete panels[id]
  return saved
}

export const TREE_PANE = 'tree'
/** `tree` is the first files pane; `tree:<n>` are the extra ones. */
export const isTreePane = (id: string) => id === TREE_PANE || /^tree:\d+$/.test(id)

/** The files panes among `ids`, first pane first, then `tree:<n>` by number: the order titles are counted in. */
export const orderTreePanes = (ids: readonly string[]): string[] =>
  ids.filter(isTreePane).sort((a, b) => Number(a.split(':')[1] ?? 0) - Number(b.split(':')[1] ?? 0))

/** The component of a split pane: one file the AI opened beside the preview (`split:<n>`). */
export const SPLIT_PANE = 'split'
export const isSplitPane = (id: string) => /^split:\d+$/.test(id)
/** The most split panes Margin shows; the bridge reads it from the UI report and refuses one more. */
export const MAX_SPLIT_PANES = 3

/** Id for a new split pane: one above the highest `split:<n>` in use. */
export function nextSplitPaneId(existing: readonly string[]): string {
  const used = existing.map((id) => Number(/^split:(\d+)$/.exec(id)?.[1] ?? 0))
  return `split:${Math.max(0, ...used) + 1}`
}

/** The component of a web pane: a bookmark's page (`web:<n>`, the bookmark's id in `params.bookmark`). */
export const WEB_PANE = 'web'
export const isWebPane = (id: string) => /^web:\d+$/.test(id)
/** The most web panes Margin keeps open; a restored layout keeps the first ones (`capWebPanes`). */
export const MAX_WEB_PANES = 6

/** Id for a new web pane: one above the highest `web:<n>` in use. */
export function nextWebPaneId(existing: readonly string[]): string {
  const used = existing.map((id) => Number(/^web:(\d+)$/.exec(id)?.[1] ?? 0))
  return `web:${Math.max(0, ...used) + 1}`
}

/** Panes that are always open: the first files pane and the preview. */
export const LOCKED_PANES = ['tree', 'viewer'] as const
export const isLockedPane = (id: string) => (LOCKED_PANES as readonly string[]).includes(id)

/** Panes whose tab has a close button: the extra files panes, the split panes and the web panes. The others are hidden
 *  from the View menu or not at all. */
export const isCloseablePane = (id: string) => (isTreePane(id) && id !== TREE_PANE) || isSplitPane(id) || isWebPane(id)

/** The locked panes that are not among `open`, in layout order. */
export const missingLockedPanes = (open: readonly string[]): string[] => LOCKED_PANES.filter((id) => !open.includes(id))

export type Direction = 'left' | 'right' | 'above' | 'below' | 'within'
/** Where dockview should put a pane: beside a pane, or at the edge of the whole layout. */
export type Position = { referencePanel: string; direction: Direction } | { direction: 'left' | 'right' }

interface Home {
  /** Tried in order; the first reference pane that is open wins. */
  anchors: { ref: string; direction: Direction }[]
  /** Where the pane goes when none of its anchors is open. */
  edge: 'left' | 'right'
}

/** The one layout table: defaultLayout and reopening a closed pane both place panes by it. */
const HOMES: Record<string, Home> = {
  tree: { anchors: [{ ref: 'viewer', direction: 'left' }, { ref: 'recent', direction: 'left' }], edge: 'left' },
  viewer: { anchors: [{ ref: 'tree', direction: 'right' }, { ref: 'recent', direction: 'left' }, { ref: 'git', direction: 'left' }], edge: 'right' },
  recent: { anchors: [{ ref: 'viewer', direction: 'right' }, { ref: 'tree', direction: 'right' }], edge: 'right' },
  git: { anchors: [{ ref: 'recent', direction: 'within' }, { ref: 'changes', direction: 'within' }, { ref: 'viewer', direction: 'right' }, { ref: 'tree', direction: 'right' }], edge: 'right' },
  changes: { anchors: [{ ref: 'recent', direction: 'below' }, { ref: 'git', direction: 'below' }, { ref: 'viewer', direction: 'right' }, { ref: 'tree', direction: 'right' }], edge: 'right' },
  split: { anchors: [{ ref: 'viewer', direction: 'right' }], edge: 'right' },
  web: { anchors: [{ ref: 'viewer', direction: 'right' }], edge: 'right' },
}

/** Widths a pane is given when it is placed. */
export const PANE_WIDTHS: Record<string, number> = { tree: 280, recent: 460 }

/** Position for adding `id` when `open` panes exist; undefined when the dock is empty. */
export function homePosition(id: string, open: readonly string[]): Position | undefined {
  if (open.length === 0) return undefined
  for (const isKind of [isTreePane, isWebPane]) {
    const sibling = isKind(id) && open.find((o) => o !== id && isKind(o))
    if (sibling) return { referencePanel: sibling, direction: 'within' }
  }
  const home = HOMES[isTreePane(id) ? TREE_PANE : isSplitPane(id) ? SPLIT_PANE : isWebPane(id) ? WEB_PANE : id]
  const anchor = home.anchors.find((a) => open.includes(a.ref))
  return anchor ? { referencePanel: anchor.ref, direction: anchor.direction } : { direction: home.edge }
}

function groupsOf(layout: unknown): string[][] {
  const out: string[][] = []
  const visit = (node: GridNode) => {
    if (node.type === 'branch') return (node.data as GridNode[]).forEach(visit)
    out.push((node.data as { views: string[] }).views)
  }
  const root = (layout as SavedLayout)?.grid?.root
  if (root) visit(root)
  return out
}

/** A pane id this build has a component for. */
const isKnownPane = (id: string) => isTreePane(id) || isSplitPane(id) || isWebPane(id) || id in PANE_TITLES
const isKnownComponent = (c: string) => isKnownPane(c) || c === SPLIT_PANE || c === WEB_PANE

/** Every grid node has a positive size and every group a list of views; floating windows included. */
function hasSoundGrid(root: GridNode | undefined, groups: SavedGroup[]): boolean {
  if (!root) return false
  const visit = (node: GridNode): boolean => {
    const size = (node as { size?: unknown }).size
    if (size !== undefined && !(typeof size === 'number' && size > 0)) return false
    if (node.type === 'branch') return Array.isArray(node.data) && (node.data as GridNode[]).every(visit)
    const group = node.data as SavedGroup
    if (!group || !Array.isArray(group.views)) return false
    groups.push(group)
    return true
  }
  return visit(root)
}

/**
 * True when a saved layout cannot be shown as it is: no docked pane, a group with no panes or a
 * zero size, a group id or pane used twice, a pane missing from the panel table, or a pane this
 * build does not know. Any arrangement of known panes, such as Files and Preview stacked as tabs
 * of one group, is not broken.
 */
export function isBrokenLayout(layout: unknown): boolean {
  const saved = layout as SavedLayout
  const panels = saved?.panels
  if (!panels || typeof panels !== 'object') return true
  const docked: SavedGroup[] = []
  if (!hasSoundGrid(saved.grid?.root, docked) || docked.length === 0) return true
  const floating: SavedGroup[] = []
  for (const f of saved.floatingGroups ?? []) {
    if (!f.data && !f.grid) return true
    if (f.data) floating.push(f.data)
    if (f.grid && !hasSoundGrid(f.grid.root, floating)) return true
  }
  const groups = [...docked, ...floating]
  const ids = groups.map((g) => (g as { id?: unknown }).id).filter((id) => id !== undefined)
  if (new Set(ids).size !== ids.length) return true
  if (groups.some((g) => !Array.isArray(g.views) || g.views.length === 0)) return true
  const views = groups.flatMap((g) => g.views)
  if (new Set(views).size !== views.length) return true
  return views.some((id) => {
    const panel = panels[id] as { contentComponent?: unknown } | undefined
    if (!panel || !isKnownPane(id)) return true
    return panel.contentComponent !== undefined && !(typeof panel.contentComponent === 'string' && isKnownComponent(panel.contentComponent))
  })
}

/** Ids of every pane in a saved layout, docked or floating. */
export const savedPanes = (layout: unknown): string[] =>
  [...groupsOf(layout), ...((layout as SavedLayout)?.floatingGroups ?? []).flatMap(floatingLeaves).map((g) => g.views)].flat()

/** Ids of the extra files panes in a saved layout, docked or floating. */
export const savedTreePanes = (layout: unknown): string[] => savedPanes(layout).filter((id) => isTreePane(id) && id !== TREE_PANE)

/** Id for a new files pane: one above the highest `tree:<n>` in use. */
export function nextTreePaneId(existing: readonly string[]): string {
  const used = existing.map((id) => Number(/^tree:(\d+)$/.exec(id)?.[1] ?? 0))
  return `tree:${Math.max(1, ...used) + 1}`
}

export const PANE_TITLES = {
  tree: 'Files',
  viewer: 'Preview',
  recent: 'Recent edits',
  git: 'Git',
  changes: 'Changes',
} as const
