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
}

/** Widths a pane is given when it is placed. */
export const PANE_WIDTHS: Record<string, number> = { tree: 280, recent: 460 }

/** Position for adding `id` when `open` panes exist; undefined when the dock is empty. */
export function homePosition(id: string, open: readonly string[]): Position | undefined {
  if (open.length === 0) return undefined
  if (isTreePane(id)) {
    const sibling = open.find((o) => o !== id && isTreePane(o))
    if (sibling) return { referencePanel: sibling, direction: 'within' }
  }
  const home = HOMES[isTreePane(id) ? TREE_PANE : id]
  const anchor = home.anchors.find((a) => open.includes(a.ref))
  return anchor ? { referencePanel: anchor.ref, direction: anchor.direction } : { direction: home.edge }
}

type Kind = 'tree' | 'viewer' | 'side'
const kindOf = (id: string): Kind => (isTreePane(id) ? 'tree' : id === 'viewer' ? 'viewer' : 'side')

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

/** True when a saved layout stacks panes that belong in separate columns, e.g. Files and Preview as tabs of one group. */
export const isCollapsed = (layout: unknown): boolean =>
  groupsOf(layout).some((views) => new Set(views.map(kindOf)).size > 1)

/** Ids of the extra files panes in a saved layout, docked or floating. */
export const savedTreePanes = (layout: unknown): string[] =>
  [...groupsOf(layout), ...((layout as SavedLayout)?.floatingGroups ?? []).flatMap(floatingLeaves).map((g) => g.views)].flat().filter((id) => isTreePane(id) && id !== TREE_PANE)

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
