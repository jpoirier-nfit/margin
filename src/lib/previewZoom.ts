/**
 * The preview's zoom state. Text previews share one font size; images and video keep a zoom per file while
 * the file's tab is open. A file shown for the first time starts at its type's saved zoom, and every zoom
 * change is saved as that type's zoom (`fit` included), so both survive a restart through `settingsStore`. A zoom
 * reached from Fit is saved as the scale it shows (Fit at 40% zoomed once is saved as 50%), so the next file of that
 * type opens at 50% of its own pixels, not at Fit. An SVG always starts at Fit and saves no zoom: its own size says
 * little about how large it should show.
 */

import { useSyncExternalStore } from 'react'
import { isVector } from './fileKind'
import type { MediaType } from './settings'
import { getSettings, setPreview } from './settingsStore'
import {
  centred, clampFont, FONT_DEFAULT, layout, panBy, placed, scaleOf, stepFont, stepZoom, zoomAt,
  type Geom, type MediaView, type SavedZoom,
} from './zoom'

export interface MediaZoom {
  type: MediaType
  view: MediaView
  /** Known once the file has loaded and the box has a size. */
  geom: Geom | null
}

const media = new Map<string, MediaZoom>()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

const beforeFont = new Set<(from: number, to: number) => void>()

/** Calls `fn` just before the text size changes, while the page still shows the old size. Returns the unsubscribe. */
export function onBeforeFontChange(fn: (from: number, to: number) => void) {
  beforeFont.add(fn)
  return () => {
    beforeFont.delete(fn)
  }
}

export const getFontSize = () => clampFont(getSettings().preview.fontSize)
export function setFontSize(size: number) {
  const from = getFontSize()
  const to = clampFont(size)
  if (to === from) return
  beforeFont.forEach((f) => f(from, to))
  setPreview({ fontSize: to })
}
export const stepFontSize = (dir: 1 | -1) => setFontSize(stepFont(getFontSize(), dir))
export const resetFontSize = () => setFontSize(FONT_DEFAULT)

/** A file's zoom, created from its type's saved zoom the first time the file is shown. */
export function mediaZoom(path: string, type: MediaType): MediaZoom {
  let z = media.get(path)
  if (!z || z.type !== type) {
    z = { type, view: { zoom: isVector(path) ? 'fit' : getSettings().preview.mediaZoom[type], x: 0, y: 0 }, geom: null }
    media.set(path, z)
  }
  return z
}

function commit(path: string, z: MediaZoom, view: MediaView) {
  media.set(path, { ...z, view })
  const saved = getSettings().preview.mediaZoom
  if (!isVector(path) && saved[z.type] !== view.zoom) setPreview({ mediaZoom: { ...saved, [z.type]: view.zoom } })
  emit()
}

/** Records the file's natural size and its box; the position is clamped to the new size. */
export function setGeom(path: string, type: MediaType, geom: Geom) {
  const z = mediaZoom(path, type)
  const g = z.geom
  if (g && g.nw === geom.nw && g.nh === geom.nh && g.bw === geom.bw && g.bh === geom.bh) return
  media.set(path, { ...z, geom, view: z.geom ? placed(z.view, geom) : centred(z.view.zoom, geom) })
  emit()
}

/** Zooms by `factor` around a point in box pixels, the centre of the box when none is given. */
export function zoomMediaBy(path: string, type: MediaType, factor: number, at?: { x: number; y: number }) {
  const z = mediaZoom(path, type)
  if (!z.geom || !Number.isFinite(factor) || factor <= 0) return
  const scale = scaleOf(z.view, z.geom) * factor
  commit(path, z, zoomAt(z.view, z.geom, scale, at?.x ?? z.geom.bw / 2, at?.y ?? z.geom.bh / 2))
}

/** One step in or out, around the centre of the box. */
export function stepMediaZoom(path: string, type: MediaType, dir: 1 | -1) {
  const z = mediaZoom(path, type)
  if (!z.geom) return
  const from = scaleOf(z.view, z.geom)
  zoomMediaBy(path, type, stepZoom(from, dir) / from)
}

/** Fit, or a zoom factor centred in the box. */
export function setMediaZoom(path: string, type: MediaType, zoom: SavedZoom) {
  const z = mediaZoom(path, type)
  commit(path, z, z.geom ? centred(zoom, z.geom) : { zoom, x: 0, y: 0 })
}

export function panMedia(path: string, type: MediaType, dx: number, dy: number) {
  const z = mediaZoom(path, type)
  if (!z.geom) return
  const view = panBy(z.view, z.geom, dx, dy)
  if (view.x === z.view.x && view.y === z.view.y) return
  media.set(path, { ...z, view })
  emit()
}

/** The files whose zoom is kept: every open tab, and the shown file even when it has no tab. */
export const mediaZoomKeep = (tabs: readonly string[], shown: string | null): string[] => (shown ? [...tabs, shown] : [...tabs])

const SPLIT = 'split:'
/** The name a split pane's zoom of `path` goes by, apart from the preview's: the two boxes differ in size. */
export const splitZoomId = (path: string) => SPLIT + path
/** Forgets one zoom: a split pane's, when the pane closes. */
export const forgetMediaZoom = (id: string) => void media.delete(id)

/** Forgets the zoom of files whose tabs closed, so a file opened again starts at its type's saved zoom. Split panes keep
 *  theirs. */
export function keepMediaZoom(open: Iterable<string>) {
  const keep = new Set(open)
  for (const p of media.keys()) if (!keep.has(p) && !p.startsWith(SPLIT)) media.delete(p)
}

/** The file's zoom for rendering; re-renders on any zoom change. */
export function useMediaZoom(path: string, type: MediaType): MediaZoom {
  const get = () => mediaZoom(path, type)
  return useSyncExternalStore(subscribe, get, get)
}

/** The scale the readout shows, or null before the file has loaded. */
export function shownScale(z: MediaZoom): number | null {
  return z.geom ? layout(z.view, z.geom).scale : null
}
