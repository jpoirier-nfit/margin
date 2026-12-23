import type { DockviewApi, DockviewGroupPanel, DockviewOptions, IDockviewPanel } from 'dockview-react'
import {
  balancePlan, balanceSizes, clampBox, leftEdgeGroup, minimumsFor, nextTreeWidth, savedTreeWidth, snapBox, TREE_WIDTH_KEY, type Box, type TreeWidth,
} from './dockLayout'
import { api as backend } from './api'
import {
  type Direction, homePosition, isBrokenLayout, isLockedPane, isSplitPane, isTreePane, isWebPane, MAX_SPLIT_PANES, MAX_WEB_PANES, missingLockedPanes,
  nextSplitPaneId, nextWebPaneId, orderTreePanes, PANE_TITLES, PANE_WIDTHS, savedTreePanes, SPLIT_PANE, TREE_PANE, WEB_PANE, withoutPanels,
} from './panes'
import { baseName } from './pins'
import { activatePane, addTreePane, getApp, paneView, showError } from './store'
import type { WebBookmark } from './webBookmarks'
import { appOrigin, lockedBookmark, webPaneShowing } from './webPanes'
import { checkWebUrl } from './webUrl'

const DEFAULT_ORDER = ['tree', 'viewer', 'recent', 'git', 'changes'] as const
let dock: DockviewApi | null = null

export const setDock = (api: DockviewApi | null) => {
  dock = api
}
export const getDock = () => dock

/** Where a new files view goes: a tab of `group`, at `index` when given. */
export interface ViewPlace {
  group: DockviewGroupPanel
  index?: number
}

/** Adds a pane at its home position (see HOMES in panes.ts), or as a tab of `at.group` while that group is open. */
export function addPane(api: DockviewApi, id: string, at?: ViewPlace) {
  const place = at && api.groups.includes(at.group) ? at : undefined
  const position = place
    ? { referenceGroup: place.group, direction: 'within' as const, ...(place.index !== undefined && { index: place.index }) }
    : homePosition(id, api.panels.map((p) => p.id))
  const kind = (isTreePane(id) ? 'tree' : id) as keyof typeof PANE_TITLES
  api.addPanel({ id, component: kind, title: PANE_TITLES[kind], ...minimumsFor(id), ...(position && { position }) })
  const neighbour = position && 'referencePanel' in position && 'direction' in position && position.direction !== 'within' ? position.referencePanel : undefined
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

/** Reset layout: the default panes, plus every locked web pane that was open. The files pane's new width is the pin. */
export function resetLayout(api: DockviewApi, bookmarks: readonly WebBookmark[]) {
  deliberately(() => {
    const locked = api.panels.map((p) => lockedBookmark(p.params, bookmarks)).filter((b): b is WebBookmark => b !== null)
    defaultLayout(api)
    locked.forEach((b) => addWebPane(api, b, true))
  })
}

/** The dock surface `pinTreeWidth` needs. */
export type TreePinDock = Pick<DockviewApi, 'toJSON' | 'getGroup' | 'onDidLayoutChange'>

/** The files pane's width pin: `pinTreeWidth` returns it. */
export interface TreePin {
  /** Re-applies the pin, as after a window resize. */
  refit(): void
  /** A sash drag started; widths seen until `dragEnd` are the owner's. */
  dragStart(): void
  /** The drag ended; the files pane's width now is the pin. */
  dragEnd(): void
  /** Runs `change` and takes the files pane's width after it as the pin. */
  deliberately(change: () => void): void
  dispose(): void
}

let treePin: TreePin | null = null

/** Runs a change the owner asked for (Balance, Reset layout); the files pane's width after it becomes the pin. */
export const deliberately = (change: () => void) => (treePin ? treePin.deliberately(change) : change())

/** Where the pinned width is kept between launches: `TREE_WIDTH_KEY` in localStorage by default. */
export interface TreeWidthStore {
  read(): string | null
  write(value: string): void
}

const localTreeWidth: TreeWidthStore = {
  read: () => {
    try {
      return localStorage.getItem(TREE_WIDTH_KEY)
    } catch {
      return null
    }
  },
  write: (value) => {
    try {
      localStorage.setItem(TREE_WIDTH_KEY, value)
    } catch {
      // Storage full or unavailable: the width is not saved this time.
    }
  },
}

/**
 * Keeps the files pane at the left edge at the width the owner set. Opening, closing or moving other panes and
 * resizing the window leave it alone: the panes to its right take the difference (dockview's resize takes space
 * from the rightmost pane first). Only a sash drag or a `deliberately` change sets a new width, and that width is
 * saved in `store`. A floating or moved files pane is left alone, and only the first files pane (`tree`) is pinned.
 * The first pin is the saved width (at least the files pane's minimum), or when there is no valid one, the width
 * after `restoreLayout`.
 */
export function pinTreeWidth(api: TreePinDock, store: TreeWidthStore = localTreeWidth): TreePin {
  const saved = savedTreeWidth(store.read(), minimumsFor(TREE_PANE).minimumWidth)
  let state: TreeWidth = { pinned: saved, settled: null }
  let dragging = false
  const apply = (taking: boolean) => {
    const id = leftEdgeGroup(api.toJSON(), TREE_PANE)
    const group = id ? api.getGroup(id) : undefined
    const next = nextTreeWidth(state, group ? group.width : null, taking || dragging)
    state = next.state
    if (group && next.resizeTo !== undefined) {
      group.api.setSize({ width: next.resizeTo })
      state = { ...state, settled: group.width }
    }
  }
  /** Takes the width now as the owner's and saves it. */
  const take = () => {
    apply(true)
    if (state.pinned !== null) store.write(String(state.pinned))
  }
  const subscription = api.onDidLayoutChange(() => apply(false))
  apply(saved === null)
  const pin: TreePin = {
    refit: () => apply(false),
    dragStart: () => {
      dragging = true
    },
    dragEnd: () => {
      dragging = false
      take()
    },
    deliberately: (change) => {
      change()
      take()
    },
    dispose: () => {
      subscription.dispose()
      if (treePin === pin) treePin = null
    },
  }
  treePin = pin
  return pin
}

/** The parts of the dock element `bindTreePin` uses. */
export interface TreePinElement {
  addEventListener: EventTarget['addEventListener']
  removeEventListener: EventTarget['removeEventListener']
  ownerDocument: Pick<Document, 'addEventListener' | 'removeEventListener'> & { defaultView: Pick<Window, 'addEventListener' | 'removeEventListener'> | null }
}

/** Every way a sash drag can end: a release, a cancel, lost pointer capture, or the window losing focus. */
const DRAG_ENDS = ['pointerup', 'pointercancel', 'lostpointercapture'] as const

/**
 * Wires a pin to the dock element `el`: a pointer press on a sash (seen in the capture phase, so nothing inside
 * can swallow it) starts a drag; a release, cancel, lost pointer capture or window blur ends it, so a drag never
 * stays open when the release is lost. A change in the element's size (the window resizing) re-applies the pin on
 * the next frame, after dockview's own proportional relayout. Returns the unbinding.
 */
export function bindTreePin(el: TreePinElement, pin: TreePin): () => void {
  const doc = el.ownerDocument
  const win = doc.defaultView
  let dragging = false
  const end = () => {
    if (!dragging) return
    dragging = false
    pin.dragEnd()
  }
  const onPointerDown = (e: Event) => {
    const target = e.target as Partial<Element> | null
    if (typeof target?.closest !== 'function' || !target.closest('.dv-sash')) return
    dragging = true
    pin.dragStart()
  }
  el.addEventListener('pointerdown', onPointerDown, { capture: true })
  DRAG_ENDS.forEach((type) => doc.addEventListener(type, end, { capture: true }))
  win?.addEventListener('blur', end)
  let frame = 0
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => pin.refit())
  })
  observer?.observe(el as unknown as Element)
  return () => {
    el.removeEventListener('pointerdown', onPointerDown, { capture: true })
    DRAG_ENDS.forEach((type) => doc.removeEventListener(type, end, { capture: true }))
    win?.removeEventListener('blur', end)
    if (observer) {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }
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

/** Opens another files pane showing `root`: a tab of `at.group` when given, else a tab beside the first. */
export function addFilesPane(root: string | null, at?: ViewPlace) {
  if (!dock) return
  const id = addTreePane(root)
  addPane(dock, id, at)
}

/** Keeps the active files view the one whose tab was shown last: clicking a tab, not only its content, makes it
 *  the view the toolbar, Cmd-T and the options menu act on. */
export const followActiveTab = (api: Pick<DockviewApi, 'onDidActivePanelChange'>) =>
  api.onDidActivePanelChange(({ panel }) => {
    if (panel && isTreePane(panel.id)) activatePane(panel.id)
  })

/** The open files views in title order, with the root each one shows. */
export const openViews = (): { id: string; root: string | null }[] =>
  orderTreePanes(dock?.panels.map((p) => p.id) ?? []).map((id) => ({ id, root: paneView(getApp(), id).root }))

/** The strip of the active files view, where Cmd-T and Cmd-O open theirs. */
export const activeViewPlace = (): ViewPlace | undefined => {
  const group = dock?.getPanel(getApp().activePane)?.group
  return group ? { group } : undefined
}

/** A new files view at `root`, by default the active view's root. */
export const newViewHere = (root: string | null = getApp().root, at?: ViewPlace) => addFilesPane(root, at)

/** Opens `path` as a new files view once the backend confirms it is a folder. The view's pane registers it as an
 *  open root, as for any root. */
export async function openFolderAsView(path: string, at?: ViewPlace) {
  try {
    const root = await backend.canonicalize(path.trim())
    await backend.listDir(root, true) // fails if not a directory
    addFilesPane(root, at)
  } catch (e) {
    showError(e)
  }
}

/** Shows the files view `id` and makes it the active one. */
export function focusView(id: string) {
  dock?.getPanel(id)?.api.setActive()
  activatePane(id)
}

/** A recent root from the "+" menu: switches to a view that already shows it, or opens one (in `at` when given).
 *  `another` opens a new view even when one is open. */
export function openRecentAsView(root: string, another = false, at?: ViewPlace) {
  const open = openViews().find((v) => v.root === root)
  if (open && !another) focusView(open.id)
  else void openFolderAsView(root, at)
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
  deliberately(() => {
    if (api.hasMaximizedGroup()) api.exitMaximizedGroup()
    const minimumOf = (id: string, axis: 'width' | 'height') => {
      const g = api.getGroup(id)
      return (axis === 'width' ? g?.minimumWidth : g?.minimumHeight) ?? 0
    }
    for (const { groupId, axis, size } of balancePlan(api.toJSON(), minimumOf)) api.getGroup(groupId)?.api.setSize({ [axis]: size })
  })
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
  deliberately(() => inside[0][0].api.setSize({ [axis]: balanceSizes(total, mins)[0] }))
}
