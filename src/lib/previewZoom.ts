/**
 * The preview's zoom state. Text previews share one font size; images and video keep a zoom per file while
 * the file's tab is open. A file shown for the first time starts at its type's saved zoom, and every zoom
 * change is saved as that type's zoom (`fit` included), so both survive a restart through `settingsStore`.
 */

import { useSyncExternalStore } from 'react'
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

export const getFontSize = () => clampFont(getSettings().preview.fontSize)
export const setFontSize = (size: number) => setPreview({ fontSize: clampFont(size) })
export const stepFontSize = (dir: 1 | -1) => setFontSize(stepFont(getFontSize(), dir))
export const resetFontSize = () => setFontSize(FONT_DEFAULT)

/** A file's zoom, created from its type's saved zoom the first time the file is shown. */
export function mediaZoom(path: string, type: MediaType): MediaZoom {
  let z = media.get(path)
  if (!z || z.type !== type) {
    z = { type, view: { zoom: getSettings().preview.mediaZoom[type], x: 0, y: 0 }, geom: null }
    media.set(path, z)
  }
  return z
}

function commit(path: string, z: MediaZoom, view: MediaView) {
  media.set(path, { ...z, view })
  const saved = getSettings().preview.mediaZoom
  if (saved[z.type] !== view.zoom) setPreview({ mediaZoom: { ...saved, [z.type]: view.zoom } })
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

/** Forgets the zoom of files whose tabs closed, so a file opened again starts at its type's saved zoom. */
export function keepMediaZoom(open: Iterable<string>) {
  const keep = new Set(open)
  for (const p of media.keys()) if (!keep.has(p)) media.delete(p)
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
