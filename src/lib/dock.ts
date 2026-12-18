import type { DockviewApi, DockviewGroupPanel, DockviewOptions, IDockviewPanel } from 'dockview-react'
import { balancePlan, balanceSizes, clampBox, minimumsFor, snapBox, type Box } from './dockLayout'
import {
  type Direction, homePosition, isBrokenLayout, isLockedPane, isSplitPane, isTreePane, isWebPane, MAX_SPLIT_PANES, MAX_WEB_PANES, missingLockedPanes,
  nextSplitPaneId, nextWebPaneId, PANE_TITLES, PANE_WIDTHS, savedTreePanes, SPLIT_PANE, WEB_PANE, withoutPanels,
} from './panes'
import { baseName } from './pins'
import { addTreePane } from './store'
import type { WebBookmark } from './webBookmarks'
import { appOrigin, lockedBookmark, webPaneShowing } from './webPanes'
import { checkWebUrl } from './webUrl'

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
  api.addPanel({ id, component: kind, title: PANE_TITLES[kind], ...minimumsFor(id), ...(position && { position }) })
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

/**
 * Shows the saved layout (`margin.layout.v1`, read by `read`), or the default one when there is none or it cannot be
 * restored, without the `removed` panes; then applies the pane caps, the always-open panes and the minimum sizes.
 */
export function restoreLayout(api: DockviewApi, read: () => string | null, removed: readonly string[], bookmarks: readonly WebBookmark[]): string[] {
  try {
    const saved = read()
    const layout = saved && withoutPanels(JSON.parse(saved), removed)
    if (layout && !isBrokenLayout(layout)) api.fromJSON(layout as Parameters<DockviewApi['fromJSON']>[0])
    else {
      defaultLayout(api)
      savedTreePanes(layout).forEach((id) => addPane(api, id))
    }
  } catch {
    defaultLayout(api)
  }
  capSplitPanes(api)
  const lost = capWebPanes(api, bookmarks)
  ensureLockedPanes(api)
  guardLockedPanes(api)
  applyMinimums(api)
  return lost
}

/** The notice for locked web panes a restored layout could not keep, or null. */
export const lostLockedNotice = (names: readonly string[]) =>
  names.length ? `Margin keeps at most ${MAX_WEB_PANES} web panes, so these locked ones were not restored: ${names.join(', ')}.` : null

/** Reset layout: the default panes, plus every locked web pane that was open. */
export function resetLayout(api: DockviewApi, bookmarks: readonly WebBookmark[]) {
  const locked = api.panels.map((p) => lockedBookmark(p.params, bookmarks)).filter((b): b is WebBookmark => b !== null)
  defaultLayout(api)
  locked.forEach((b) => addWebPane(api, b, true))
}

/** Puts back any locked pane a saved layout lacks, at its home position. */
export function ensureLockedPanes(api: DockviewApi) {
  missingLockedPanes(api.panels.map((p) => p.id)).forEach((id) => addPane(api, id))
}

/** Re-adds a locked pane that is removed by any route; a layout swap that restores it in the same tick is left alone. */
export function guardLockedPanes(api: DockviewApi) {
  return api.onDidRemovePanel((p) => {
    if (isLockedPane(p.id)) queueMicrotask(() => ensureLockedPanes(api))
  })
}

/** Closes a pane, or reopens it in its own place. Locked panes stay open. */
export function togglePane(id: string) {
  if (isLockedPane(id)) return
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

/** The file a split pane shows. */
export const splitPath = (panel: IDockviewPanel): string | null =>
  typeof panel.params?.path === 'string' ? (panel.params.path as string) : null

/**
 * Opens `path` in a split pane to the right of or below the preview, for the bridge. A file already in a split pane is
 * shown there again; at `MAX_SPLIT_PANES` nothing opens. `background` leaves the active pane in front.
 */
export function openSplitPane(path: string, direction: 'right' | 'below', background: boolean): 'opened' | 'shown' | 'full' | 'no-dock' {
  if (!dock) return 'no-dock'
  const splits = dock.panels.filter((p) => isSplitPane(p.id))
  const same = splits.find((p) => splitPath(p) === path)
  if (same) {
    if (!background) same.api.setActive()
    return 'shown'
  }
  if (splits.length >= MAX_SPLIT_PANES) return 'full'
  const id = nextSplitPaneId(dock.panels.map((p) => p.id))
  const position = dock.getPanel('viewer') ? { referencePanel: 'viewer', direction } : { direction: 'right' as const }
  dock.addPanel({ id, component: SPLIT_PANE, title: baseName(path), params: { path }, position, inactive: background, ...minimumsFor(id) })
  return 'opened'
}

function addWebPane(api: DockviewApi, bookmark: WebBookmark, background: boolean) {
  const id = nextWebPaneId(api.panels.map((p) => p.id))
  const position = homePosition(id, api.panels.map((p) => p.id))
  api.addPanel({ id, component: WEB_PANE, title: bookmark.name, params: { bookmark: bookmark.id }, inactive: background, ...minimumsFor(id), ...(position && { position }) })
}

/**
 * Opens a bookmark in a web pane, or shows the pane already open at its address. Nothing opens for an address
 * `checkWebUrl` refuses, a bookmark that is gone, or at `MAX_WEB_PANES`.
 */
export function openWebPane(id: string, bookmarks: readonly WebBookmark[]): 'opened' | 'shown' | 'full' | 'unknown' | 'refused' | 'no-dock' {
  if (!dock) return 'no-dock'
  const bookmark = bookmarks.find((b) => b.id === id)
  if (!bookmark) return 'unknown'
  const check = checkWebUrl(bookmark.url, appOrigin())
  if (!check.ok) return 'refused'
  const open = webPaneShowing(dock.panels, bookmarks, check.url)
  if (open) {
    open.api.setActive()
    return 'shown'
  }
  if (dock.panels.filter((p) => isWebPane(p.id)).length >= MAX_WEB_PANES) return 'full'
  addWebPane(dock, bookmark, false)
  return 'opened'
}

/**
 * Keeps at most `MAX_WEB_PANES` web panes, locked ones first, each kind in layout order. Returns the names of the
 * locked panes it closed, so the owner hears about them.
 */
export function capWebPanes(api: Pick<DockviewApi, 'panels' | 'removePanel'>, bookmarks: readonly WebBookmark[]): string[] {
  const web = api.panels.filter((p) => isWebPane(p.id))
  const locked = web.filter((p) => lockedBookmark(p.params, bookmarks))
  const keep = new Set([...locked, ...web.filter((p) => !locked.includes(p))].slice(0, MAX_WEB_PANES))
  const gone = web.filter((p) => !keep.has(p))
  gone.forEach((p) => api.removePanel(p))
  return gone.map((p) => lockedBookmark(p.params, bookmarks)?.name).filter((n): n is string => n !== undefined)
}

/** Closes the split panes past the first `MAX_SPLIT_PANES` in the layout: a restored layout never holds more than the cap. */
export function capSplitPanes(api: Pick<DockviewApi, 'panels' | 'removePanel'>) {
  api.panels.filter((p) => isSplitPane(p.id)).slice(MAX_SPLIT_PANES).forEach((p) => api.removePanel(p))
}

/** Closes every split pane showing `path`; returns how many closed. */
export function closeSplitPanes(path: string): number {
  if (!dock) return 0
  const gone = dock.panels.filter((p) => isSplitPane(p.id) && splitPath(p) === path)
  gone.forEach((p) => dock?.removePanel(p))
  return gone.length
}

/** Applies each pane's minimum size; saved layouts from before the minimums existed get them too. */
export function applyMinimums(api: DockviewApi) {
  api.panels.forEach((p) => p.api.setConstraints(minimumsFor(p.id)))
}

const isFloating = (g: DockviewGroupPanel) => g.api.location.type === 'floating'

/** Top-left and size of `el` relative to the dock area that holds it. */
function boxWithin(el: Element, host: Element): Box {
  const r = el.getBoundingClientRect()
  const h = host.getBoundingClientRect()
  return { left: r.left - h.left, top: r.top - h.top, width: r.width, height: r.height }
}

/** While a floating pane is dragged: stick to the window edges and to the edges of other panes. */
export const snapFloatingDrag: NonNullable<DockviewOptions['transformFloatingGroupDrag']> = ({ group, proposed, container, others }) => {
  const host = group.element.closest('.dock')
  const docked = host ? (dock?.groups ?? []).filter((g) => g !== group && !isFloating(g)).map((g) => boxWithin(g.element, host)) : []
  return snapBox(proposed, container, [...others, ...docked])
}

/** Pops a pane out of the grid into a floating window, just offset from where it was. */
export function floatPane(api: DockviewApi, panel: IDockviewPanel) {
  const host = panel.group.element.closest('.dock')
  if (!host) return api.addFloatingGroup(panel)
  const at = boxWithin(panel.group.element, host)
  const box = clampBox(
    { left: at.left + 24, top: at.top + 24, width: Math.min(Math.max(at.width, 360), 560), height: Math.min(Math.max(at.height, 260), 480) },
    boxWithin(host, host),
  )
  api.addFloatingGroup(panel, { x: box.left, y: box.top, width: box.width, height: box.height })
}

const POSITIONS: Record<Direction, 'left' | 'right' | 'top' | 'bottom' | 'center'> = {
  left: 'left', right: 'right', above: 'top', below: 'bottom', within: 'center',
}

/** Puts every pane of a floating group back in its home place (HOMES in panes.ts). */
export function dockGroup(api: DockviewApi, group: DockviewGroupPanel) {
  for (const panel of [...group.panels]) {
    const gridGroups = api.groups.filter((g) => !isFloating(g) && g !== group && g.panels.length > 0)
    const position = homePosition(panel.id, gridGroups.flatMap((g) => g.panels.map((p) => p.id)))
    const reference = position && 'referencePanel' in position ? api.getPanel(position.referencePanel)?.group : gridGroups[0]
    if (!position || !reference) {
      panel.api.moveTo({ group: api.addGroup(), position: 'center' })
      continue
    }
    panel.api.moveTo({ group: reference, position: POSITIONS[position.direction] })
  }
}

export function dockAllFloating(api: DockviewApi) {
  api.groups.filter(isFloating).forEach((g) => dockGroup(api, g))
}

/** Evens out the sizes of the current layout without moving any pane; minimums win. */
export function balanceLayout(api: DockviewApi) {
  if (api.hasMaximizedGroup()) api.exitMaximizedGroup()
  const minimumOf = (id: string, axis: 'width' | 'height') => {
    const g = api.getGroup(id)
    return (axis === 'width' ? g?.minimumWidth : g?.minimumHeight) ?? 0
  }
  for (const { groupId, axis, size } of balancePlan(api.toJSON(), minimumOf)) api.getGroup(groupId)?.api.setSize({ [axis]: size })
}

/** Double-clicking a divider gives the two panes beside it an even share of the space they have together. */
export function balanceAtSash(api: DockviewApi, target: EventTarget | null) {
  const sash = target instanceof Element ? target.closest('.dv-sash') : null
  const sashes = sash?.parentElement
  const split = sashes?.closest('.dv-split-view-container')
  if (!sash || !sashes || !split) return
  const views = [...split.querySelectorAll(':scope > .dv-view-container > .dv-view')]
  const at = [...sashes.children].indexOf(sash)
  const pair = views.slice(at, at + 2)
  if (pair.length < 2) return
  const axis = split.classList.contains('dv-horizontal') ? 'width' : 'height'
  const inside = pair.map((view) =>
    api.groups.filter((g) => !isFloating(g) && view.contains(g.element)).sort((a, b) => (a.element.compareDocumentPosition(b.element) & 4 ? -1 : 1)),
  )
  if (inside.some((groups) => groups.length === 0)) return
  const mins = inside.map((groups) => Math.max(...groups.map((g) => (axis === 'width' ? g.minimumWidth : g.minimumHeight))))
  const total = pair.reduce((sum, v) => sum + v.getBoundingClientRect()[axis], 0)
  inside[0][0].api.setSize({ [axis]: balanceSizes(total, mins)[0] })
}
