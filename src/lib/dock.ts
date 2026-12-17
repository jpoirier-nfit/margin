import type { DockviewApi } from 'dockview-react'
import { homePosition, isTreePane, PANE_TITLES, PANE_WIDTHS } from './panes'
import { addTreePane } from './store'

const DEFAULT_ORDER = ['tree', 'viewer', 'recent', 'git', 'changes'] as const
let dock: DockviewApi | null = null

export const setDock = (api: DockviewApi | null) => {
  dock = api
}
export const getDock = () => dock

/** Adds a pane at its home position (see HOMES in panes.ts). */
export function addPane(api: DockviewApi, id: string) {
  const position = homePosition(id, api.panels.map((p) => p.id))
  const kind = (isTreePane(id) ? 'tree' : id) as keyof typeof PANE_TITLES
  api.addPanel({ id, component: kind, title: PANE_TITLES[kind], ...(position && { position }) })
  const neighbour = position && 'referencePanel' in position && position.direction !== 'within' ? position.referencePanel : undefined
  for (const key of [id, neighbour]) {
    const width = key ? PANE_WIDTHS[key] : undefined
    if (width) api.getPanel(key!)?.api.setSize({ width })
  }
}

export function defaultLayout(api: DockviewApi) {
  api.clear()
  DEFAULT_ORDER.forEach((id) => addPane(api, id))
  // Each split redistributes the columns, so the widths are set again once every pane is placed.
  for (const [id, width] of Object.entries(PANE_WIDTHS)) api.getPanel(id)?.api.setSize({ width })
  api.getPanel('recent')?.api.setActive()
}

/** Closes a pane, or reopens it in its own place. */
export function togglePane(id: string) {
  const existing = dock?.getPanel(id)
  if (existing) dock?.removePanel(existing)
  else if (dock) addPane(dock, id)
}

/** Opens another files pane, as a tab beside the first, showing `root`. */
export function addFilesPane(root: string | null) {
  if (!dock) return
  const id = addTreePane(root)
  addPane(dock, id)
}
