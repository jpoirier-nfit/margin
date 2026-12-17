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

interface SavedLayout {
  grid?: { root?: GridNode }
  panels?: Record<string, unknown>
}

/** Removes `removed` panels from every group of a saved dockview layout; null when a group would be left empty. */
export function withoutPanels(layout: unknown, removed: readonly string[]): unknown | null {
  const saved = structuredClone(layout) as SavedLayout
  const panels = saved?.panels
  if (!panels) return layout
  let emptied = false
  const visit = (node: GridNode) => {
    if (node.type === 'branch') return (node.data as GridNode[]).forEach(visit)
    const group = node.data as { views: string[]; activeView?: string }
    group.views = group.views.filter((v) => !removed.includes(v))
    if (group.views.length === 0) emptied = true
    else if (group.activeView && removed.includes(group.activeView)) group.activeView = group.views[0]
  }
  if (saved.grid?.root) visit(saved.grid.root)
  if (emptied) return null
  for (const id of removed) delete panels[id]
  return saved
}
