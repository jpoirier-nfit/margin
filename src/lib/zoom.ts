/** Preview zoom math: font size for text previews, scale and position for images and video. No I/O. */

import type { FileKind } from './fileKind'

export const FONT_MIN = 8
export const FONT_MAX = 40
export const FONT_DEFAULT = 12

/** Media zoom is a factor of the file's own pixel size: 1 is 100%. */
export const ZOOM_MIN = 0.01
export const ZOOM_MAX = 32
export const ZOOM_STEP = 1.25

/** Space kept around a fitted image or video, in CSS pixels per side. */
export const FIT_MARGIN = 16

/** Wheel distance, in pixels, that makes one font size step. */
export const FONT_WHEEL_PX = 20
/** Largest wheel distance one event counts, so a fast flick or a page delta cannot jump the zoom. */
export const WHEEL_CAP_PX = 120
const WHEEL_RATE = 0.002
const PINCH_RATE = 0.01
const LINE_PX = 16

export type ZoomTarget = 'text' | 'image' | 'video'
export type SavedZoom = number | 'fit'

/** What a preview zooms: text by font size, images and video by scale; audio and PDF not at all. */
export function zoomTargetOf(kind: FileKind): ZoomTarget | null {
  if (kind === 'image' || kind === 'video') return kind
  if (kind === 'audio' || kind === 'pdf') return null
  return 'text'
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** A whole pixel size between the limits; anything that is not a finite number is the default. */
export function clampFont(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(Math.round(v), FONT_MIN, FONT_MAX) : FONT_DEFAULT
}

/** A zoom factor between the limits; anything that is not a finite positive number is 100%. */
export function clampZoom(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? clamp(v, ZOOM_MIN, ZOOM_MAX) : 1
}

/** `fit`, or a clamped zoom factor; anything else is `fit`. */
export function parseSavedZoom(v: unknown): SavedZoom {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? clampZoom(v) : 'fit'
}

export const stepFont = (size: number, dir: 1 | -1) => clampFont(clampFont(size) + dir)
export const stepZoom = (scale: number, dir: 1 | -1) => clampZoom(clampZoom(scale) * ZOOM_STEP ** dir)

export interface WheelLike {
  deltaX: number
  deltaY: number
  /** 0 pixels, 1 lines, 2 pages. */
  deltaMode: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/** Wheel deltas in pixels, whatever unit the event used; `page` is the height of one page. */
export function wheelPixels(e: WheelLike, page: number): { x: number; y: number } {
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? page : 1
  const px = (v: number) => (Number.isFinite(v) ? v * unit : 0)
  return { x: px(e.deltaX), y: px(e.deltaY) }
}

/** The zoom factor for one wheel event's vertical pixels: up zooms in. A pinch moves in small deltas, so it counts more. */
export function wheelFactor(dy: number, pinch: boolean): number {
  return Math.exp(-clamp(dy, -WHEEL_CAP_PX, WHEEL_CAP_PX) * (pinch ? PINCH_RATE : WHEEL_RATE))
}

/**
 * Turns wheel pixels into font size steps. `acc` carries the remainder between events and starts again when
 * the direction turns. One event makes at most one step, so a trackpad's inertia or a page delta stays smooth.
 */
export function wheelFontSteps(acc: number, dy: number): { steps: -1 | 0 | 1; acc: number } {
  const d = clamp(Number.isFinite(dy) ? dy : 0, -WHEEL_CAP_PX, WHEEL_CAP_PX)
  const sum = Math.sign(d) !== 0 && Math.sign(d) !== Math.sign(acc) ? d : acc + d
  if (sum <= -FONT_WHEEL_PX) return { steps: 1, acc: 0 }
  if (sum >= FONT_WHEEL_PX) return { steps: -1, acc: 0 }
  return { steps: 0, acc: sum }
}

export type WheelAction =
  | { kind: 'font'; dy: number }
  | { kind: 'zoom'; factor: number }
  | { kind: 'pan'; dx: number; dy: number }

/**
 * What one wheel event does. Text: Cmd or Ctrl changes the font size, a plain wheel scrolls (null).
 * Images and video: a plain wheel zooms, Cmd or Ctrl (a pinch sends Ctrl) zooms at the pinch rate, Shift alone pans;
 * Shift with Cmd or Ctrl zooms.
 */
export function wheelAction(target: ZoomTarget, e: WheelLike, page: number): WheelAction | null {
  const { x, y } = wheelPixels(e, page)
  if (target === 'text') return e.metaKey || e.ctrlKey ? { kind: 'font', dy: y } : null
  if (e.shiftKey && !e.ctrlKey && !e.metaKey) return { kind: 'pan', dx: x, dy: y }
  return y === 0 ? null : { kind: 'zoom', factor: wheelFactor(y, e.ctrlKey || e.metaKey) }
}

export interface KeyLike {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  repeat: boolean
  isComposing?: boolean
  keyCode?: number
}

export type ZoomKey = 'in' | 'out' | 'reset'

const BY_KEY: Record<string, ZoomKey> = { '+': 'in', '=': 'in', '-': 'out', _: 'out', '0': 'reset' }
const BY_CODE: Record<string, ZoomKey> = {
  Equal: 'in', NumpadAdd: 'in', Minus: 'out', NumpadSubtract: 'out', Digit0: 'reset', Numpad0: 'reset',
}

/**
 * Cmd-+ (or Cmd-=), Cmd-- and Cmd-0, Shift allowed. The typed character decides; the physical key is used
 * only when the character is not ASCII (a layout where Cmd-0 types a letter such as `à`), so a layout whose
 * Equal key types `]` keeps Cmd-] for history. A held key and an IME composition do nothing.
 */
export function zoomKey(e: KeyLike): ZoomKey | null {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.isComposing || e.keyCode === 229) return null
  const byKey = BY_KEY[e.key]
  if (byKey) return byKey
  const ascii = e.key.length === 1 && e.key.charCodeAt(0) < 128
  return ascii ? null : (BY_CODE[e.code] ?? null)
}

/** Natural size of the image or video and the size of the box showing it, in CSS pixels. */
export interface Geom {
  nw: number
  nh: number
  bw: number
  bh: number
  /** `width` for an SVG: Fit fills the box's width, past 100% too, since it stays sharp at any size. */
  fit?: 'width'
}

/** A file's zoom and the top-left corner of the content inside the box (ignored while `fit`). */
export interface MediaView {
  zoom: SavedZoom
  x: number
  y: number
}

const size = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0)

/** The largest zoom that shows the whole file inside the box with a margin, never above 100%; see `Geom.fit` for an SVG. */
export function fitScale(g: Geom): number {
  const nw = size(g.nw)
  const nh = size(g.nh)
  if (!nw || !nh) return 1
  const room = (b: number) => Math.max(1, size(b) - 2 * FIT_MARGIN)
  if (g.fit === 'width') return clampZoom(room(g.bw) / nw)
  return clampZoom(Math.min(1, room(g.bw) / nw, room(g.bh) / nh))
}

export const scaleOf = (v: MediaView, g: Geom) => (v.zoom === 'fit' ? fitScale(g) : clampZoom(v.zoom))

/** Centred when the content is smaller than the box, otherwise kept so the content covers the box. */
function clampAxis(pos: number, content: number, box: number): number {
  if (content <= box) return (box - content) / 2
  return clamp(Number.isFinite(pos) ? pos : 0, box - content, 0)
}

/** Where the content goes: scale, top-left corner and size, always reachable inside the box. */
export function layout(v: MediaView, g: Geom): { scale: number; left: number; top: number; width: number; height: number } {
  const scale = scaleOf(v, g)
  const width = (size(g.nw) || size(g.bw)) * scale
  const height = (size(g.nh) || size(g.bh)) * scale
  return {
    scale,
    left: clampAxis(v.x, width, size(g.bw)),
    top: clampAxis(v.y, height, size(g.bh)),
    width,
    height,
  }
}

/** The view with its position clamped, so a saved or stale position can never hide the content. */
export function placed(v: MediaView, g: Geom): MediaView {
  if (v.zoom === 'fit') return { zoom: 'fit', x: 0, y: 0 }
  const l = layout(v, g)
  return { zoom: l.scale, x: l.left, y: l.top }
}

/** Zooms to `scale`, keeping the point under (ax, ay), in box pixels, where it is. */
export function zoomAt(v: MediaView, g: Geom, scale: number, ax: number, ay: number): MediaView {
  const from = layout(v, g)
  const to = clampZoom(scale)
  const k = to / from.scale
  return placed({ zoom: to, x: ax - (ax - from.left) * k, y: ay - (ay - from.top) * k }, g)
}

/** A zoom centred in the box. */
export function centred(zoom: SavedZoom, g: Geom): MediaView {
  if (zoom === 'fit') return { zoom: 'fit', x: 0, y: 0 }
  const l = layout({ zoom, x: 0, y: 0 }, g)
  return placed({ zoom: l.scale, x: (size(g.bw) - l.width) / 2, y: (size(g.bh) - l.height) / 2 }, g)
}

/**
 * Moves the content against the scroll direction, as scrolling a page does. Fit pans only when the file
 * overflows the box (one too large to fit at the smallest zoom); it then keeps that scale as a number.
 */
export function panBy(v: MediaView, g: Geom, dx: number, dy: number): MediaView {
  if (v.zoom === 'fit' && !canPan(v, g)) return v
  const l = layout(v, g)
  return placed({ zoom: l.scale, x: l.left - (Number.isFinite(dx) ? dx : 0), y: l.top - (Number.isFinite(dy) ? dy : 0) }, g)
}

/** True when the content is larger than the box in either direction, so dragging can move it. */
export function canPan(v: MediaView, g: Geom): boolean {
  const l = layout(v, g)
  return l.width > size(g.bw) || l.height > size(g.bh)
}

export const percent = (scale: number) => `${Math.round(scale * 100)}%`

/** True when the file reported a pixel size (an SVG without width and height has none, so 100% means nothing). */
export const hasPixels = (g: Geom) => size(g.nw) > 0 && size(g.nh) > 0

/** Pointer movement, in pixels, before a press becomes a drag; a shorter press stays a click. */
export const DRAG_SLOP = 3
/** Height of the video controls strip at the bottom of the element; a press there is left to the controls. */
export const VIDEO_CONTROLS_PX = 48

/** Whether a press at `clientY` may start a pan: anywhere on an image, above the controls strip on a video. */
export function dragStartsPan(type: 'image' | 'video', clientY: number, mediaBottom: number): boolean {
  return type === 'image' || clientY < mediaBottom - VIDEO_CONTROLS_PX
}

/** The pan a drag from `from` to `to` makes: the content follows the pointer. */
export function dragPan(from: { x: number; y: number }, to: { x: number; y: number }): { dx: number; dy: number } {
  return { dx: from.x - to.x, dy: from.y - to.y }
}

/**
 * The scroll position that keeps the same text at the top after the text size changed: the old position scaled
 * by how much the content grew. Without a usable old height the position stays.
 */
export function keptScrollTop(before: { top: number; height: number }, height: number): number {
  const ok = (v: number) => Number.isFinite(v) && v > 0
  return ok(before.height) && ok(height) && Number.isFinite(before.top) ? Math.max(0, (before.top * height) / before.height) : before.top
}
