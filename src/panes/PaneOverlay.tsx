import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react'
import { blockLines } from '../lib/markdownHighlights'
import { AI_SCROLL_WINDOW_MS, ownerScrolledBy, PALETTE, snapshotFrame, TAB_SIZE, type Colour, type SnapshotFrame, type Geometry, type Highlight, type LinePoint, type Loaded, type PaneModel, type PanePoint, type Point, type ScrollWatch, type View } from '../lib/paneControl'
import { getPane, paneOwnerScrolled, paneViewChanged, registerPane, subscribePanes } from '../lib/paneControlStore'

/** Where the source view's text sits in the scrolled content, in CSS pixels, plus the pane's size. */
export interface Metrics {
  lineTop: number
  lineHeight: number
  textLeft: number
  charWidth: number
  contentWidth: number
  paneWidth: number
  paneHeight: number
}

export interface Measured {
  geometry: Geometry
  /** Only in the source view, where every line is one row. */
  metrics: Metrics | null
  paneWidth: number
  paneHeight: number
}

export type Item = (
  | { kind: 'rect'; key: string; x: number; y: number; w: number; h: number; colour: string; fill: number; stroke: number }
  | { kind: 'path'; key: string; d: string; colour: string; width: number; fill: boolean }
  | { kind: 'text'; key: string; x: number; y: number; text: string; colour: string; size: number }
) & { pulse?: boolean }

/** How long a highlight the AI just added pulses (`.pane-pulse` in styles.css runs this long). */
export const PULSE_MS = 1000
/** When each highlight was first drawn. A highlight op makes a new object, so the same object is the same highlight;
 *  shared by every pane so a remount or a re-render does not pulse it again. */
const firstDrawn = new WeakMap<Highlight, number>()

/** The ids of `highlights` first drawn less than `PULSE_MS` before `now`; the ones not seen before count as drawn now.
 *  Time-based rather than once-only, so asking twice in one render (React's strict mode) gives the same answer. */
export function freshHighlights(highlights: readonly Highlight[], now: number, seen: WeakMap<Highlight, number> = firstDrawn): Set<string> {
  const out = new Set<string>()
  for (const h of highlights) {
    let at = seen.get(h)
    if (at === undefined) seen.set(h, (at = now))
    if (now - at < PULSE_MS) out.add(h.id)
  }
  return out
}

/** A palette name to its colour. Anything else, which the backend never sends, draws grey. */
export const colourOf = (c: Colour | string): string => (Object.prototype.hasOwnProperty.call(PALETTE, c) ? PALETTE[c as Colour] : PALETTE.grey)

/** Characters into a line that column math expands tabs for; past it each character counts one cell, so a very long
 *  line (a minified file) costs at most this much to measure. */
export const MAX_CELL_CHARS = 10_000

/** Cells before each of the first `MAX_CELL_CHARS` characters of `text`, and after the last of them: a tab advances to
 *  the next multiple of `TAB_SIZE`, anything else one cell. */
export function cellOffsets(text: string): Uint32Array {
  const out = new Uint32Array(Math.min(text.length, MAX_CELL_CHARS) + 1)
  let i = 0
  let cells = 0
  for (const ch of text) {
    if (i >= MAX_CELL_CHARS) break
    out[i++] = cells
    cells = ch === '\t' ? (Math.floor(cells / TAB_SIZE) + 1) * TAB_SIZE : cells + 1
  }
  out[i] = cells
  return out.subarray(0, i + 1)
}

/** Character cells from the start of a line to column `col` (characters, 0 at the start; a fraction goes part way into
 *  a cell), from the line's `cellOffsets`; columns past the end, or past `MAX_CELL_CHARS`, count one cell each. */
export function cellAt(offsets: Uint32Array, col: number): number {
  const whole = Math.floor(col)
  const last = offsets.length - 1
  return whole <= last ? offsets[whole] + (col - whole) : offsets[last] + (col - last)
}

const NO_CELLS = new Uint32Array(1)
/** Each loaded text's line offsets, worked out once per load and per line, the first time a shape needs them. */
const offsetCache = new WeakMap<Loaded, Map<number, Uint32Array>>()
function offsetsOf(loaded: Loaded | null, line: number): Uint32Array {
  const text = loaded?.lines[line - 1]
  if (!loaded || text === undefined) return NO_CELLS
  let lines = offsetCache.get(loaded)
  if (!lines) offsetCache.set(loaded, (lines = new Map()))
  let offsets = lines.get(line)
  if (!offsets) lines.set(line, (offsets = cellOffsets(text)))
  return offsets
}

const isLine = (p: Point): p is LinePoint => 'line' in p
const r1 = (n: number) => Math.round(n * 10) / 10

/** The arrowhead at `to`, pointing away from `from`, and how far to pull the shaft back so it ends inside the head. */
function head(from: [number, number], to: [number, number], width: number): { d: string; back: [number, number] } {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  const len = Math.hypot(dx, dy) || 1
  const [ux, uy] = [dx / len, dy / len]
  const size = 6 + 2 * width
  const base: [number, number] = [to[0] - ux * size, to[1] - uy * size]
  const [px, py] = [-uy * size * 0.5, ux * size * 0.5]
  const d = `M${r1(to[0])} ${r1(to[1])}L${r1(base[0] + px)} ${r1(base[1] + py)}L${r1(base[0] - px)} ${r1(base[1] - py)}Z`
  return { d, back: [to[0] - ux * size * 0.8, to[1] - uy * size * 0.8] }
}

/**
 * The shapes to draw for `model`: `lines` in the scrolled content's coordinates (they move with the text), `pane` in
 * the pane's own (they stay put while it scrolls). Line anchors are drawn only in the source view, where each file line
 * is one row of known height; a column is a character, measured in the monospace cells the text takes. The shapes of
 * a highlight whose id is in `pulse` are marked to pulse.
 */
export function layout(model: PaneModel, m: Measured | null, pulse: ReadonlySet<string> = new Set()): { lines: Item[]; pane: Item[] } {
  const lines: Item[] = []
  const pane: Item[] = []
  if (!m) return { lines, pane }
  const g = m.metrics
  const rowTop = (line: number) => (g ? g.lineTop + (line - 1) * g.lineHeight : 0)
  const xAt = (line: number, col: number) => (g ? g.textLeft + cellAt(offsetsOf(model.loaded, line), col) * g.charWidth : 0)
  const noteSize = g ? Math.max(9, g.lineHeight * 0.6) : 11
  const label = (key: string, x: number, y: number, t: string, colour: string, size: number, into: Item[]) => {
    const w = [...t].length * size * 0.62 + 8
    into.push({ kind: 'rect', key: `${key}:bg`, x: r1(x), y: r1(y - size), w: r1(w), h: r1(size * 1.45), colour, fill: 0.9, stroke: 0 })
    into.push({ kind: 'text', key, x: r1(x + 4), y: r1(y), text: t, colour: '#0d1117', size })
  }

  if (g)
    for (const h of model.highlights) {
      const from = lines.length
      const colour = colourOf(h.colour)
      const y = rowTop(h.line)
      if (h.startCol !== null && h.endCol !== null) {
        const x0 = xAt(h.line, h.startCol - 1)
        const x1 = xAt(h.line, h.endCol)
        lines.push({ kind: 'rect', key: `h:${h.id}`, x: r1(x0), y: r1(y), w: r1(x1 - x0), h: r1(g.lineHeight), colour, fill: 0.32, stroke: 0 })
        lines.push({ kind: 'rect', key: `h:${h.id}:u`, x: r1(x0), y: r1(y + g.lineHeight - 2), w: r1(x1 - x0), h: 2, colour, fill: 1, stroke: 0 })
      } else {
        const x = g.textLeft - 4
        const h2 = (h.toLine - h.line + 1) * g.lineHeight
        lines.push({ kind: 'rect', key: `h:${h.id}`, x: r1(x), y: r1(y), w: r1(Math.max(g.contentWidth - x, 0)), h: r1(h2), colour, fill: 0.18, stroke: 0 })
        lines.push({ kind: 'rect', key: `h:${h.id}:bar`, x: r1(x), y: r1(y), w: 3, h: r1(h2), colour, fill: 0.9, stroke: 0 })
      }
      if (h.note) label(`h:${h.id}:note`, xAt(h.line, model.loaded?.lengths[h.line - 1] ?? 0) + 2 * g.charWidth, y + g.lineHeight * 0.78, h.note, colour, noteSize, lines)
      if (pulse.has(h.id)) for (let i = from; i < lines.length; i++) lines[i].pulse = true
    }

  for (const d of model.drawings) {
    if (d.anchor === 'lines' && !g) continue
    const into = d.anchor === 'lines' ? lines : pane
    const colour = colourOf(d.colour)
    const at = (p: Point): [number, number] =>
      isLine(p) ? [xAt(p.line, p.col), rowTop(p.line) + (g?.lineHeight ?? 0) / 2] : [(p as PanePoint).x * m.paneWidth, (p as PanePoint).y * m.paneHeight]
    const key = `d:${d.id}`
    const pts = d.points.map(at)
    if (d.shape === 'arrow') {
      const { d: tip, back } = head(pts[0], pts[1], d.width)
      into.push({ kind: 'path', key, d: `M${r1(pts[0][0])} ${r1(pts[0][1])}L${r1(back[0])} ${r1(back[1])}`, colour, width: d.width, fill: false })
      into.push({ kind: 'path', key: `${key}:head`, d: tip, colour, width: 1, fill: true })
    } else if (d.shape === 'box') {
      let [x0, y0, x1, y1] = [pts[0][0], pts[0][1], pts[1][0], pts[1][1]]
      if (g && d.anchor === 'lines') {
        const [a, b] = d.points as LinePoint[]
        ;[y0, y1] = [rowTop(Math.min(a.line, b.line)), rowTop(Math.max(a.line, b.line)) + g.lineHeight]
        if (a.col === 0 && b.col === 0) [x0, x1] = [g.textLeft - 4, g.contentWidth - 4]
      }
      into.push({ kind: 'rect', key, x: r1(Math.min(x0, x1)), y: r1(Math.min(y0, y1)), w: r1(Math.abs(x1 - x0)), h: r1(Math.abs(y1 - y0)), colour, fill: 0, stroke: d.width })
    } else if (d.shape === 'underline' && g) {
      const [a, b] = d.points as LinePoint[]
      const whole = a.col === 0 && b.col === 0
      const x0 = whole ? g.textLeft : Math.min(pts[0][0], pts[1][0])
      const x1 = whole ? xAt(a.line, model.loaded?.lengths[a.line - 1] ?? 0) : Math.max(pts[0][0], pts[1][0])
      const y = rowTop(a.line) + g.lineHeight - 1
      into.push({ kind: 'path', key, d: `M${r1(x0)} ${r1(y)}L${r1(x1)} ${r1(y)}`, colour, width: d.width, fill: false })
    } else if (d.shape === 'polyline') {
      into.push({ kind: 'path', key, d: pts.map(([x, y], i) => `${i ? 'L' : 'M'}${r1(x)} ${r1(y)}`).join(''), colour, width: d.width, fill: false })
    } else if (d.shape === 'label' && d.text) {
      const size = d.anchor === 'lines' ? noteSize : 12
      label(key, pts[0][0], pts[0][1] + size * 0.35, d.text, colour, size, into)
    }
  }
  return { lines, pane }
}

/** Shapes as SVG. Text is React text, so a note or label is never markup. */
export function OverlaySvg({ items, layer }: { items: Item[]; layer: 'lines' | 'pane' }) {
  if (!items.length) return null
  return (
    <svg className={`pane-overlay pane-overlay-${layer}`} width={layer === 'lines' ? 1 : undefined} height={layer === 'lines' ? 1 : undefined} aria-hidden="true">
      {items.map((it) => {
        const pulse = it.pulse ? 'pane-pulse' : undefined
        if (it.kind === 'rect')
          return (
            <rect key={it.key} className={pulse} x={it.x} y={it.y} width={it.w} height={it.h} rx={it.stroke ? 3 : 0} fill={it.fill ? it.colour : 'none'} fillOpacity={it.fill || undefined}
              stroke={it.stroke ? it.colour : undefined} strokeWidth={it.stroke || undefined} />
          )
        if (it.kind === 'path')
          return <path key={it.key} className={pulse} d={it.d} fill={it.fill ? it.colour : 'none'} stroke={it.colour} strokeWidth={it.width} strokeLinecap="round" strokeLinejoin="round" />
        return (
          <text key={it.key} x={it.x} y={it.y} fill={it.colour} fontSize={it.size} className={pulse ? `pane-overlay-text ${pulse}` : 'pane-overlay-text'}>
            {it.text}
          </text>
        )
      })}
    </svg>
  )
}

/** The rendered blocks a highlight can mark (`markdownHighlights.ts`). */
const BLOCKS = '.markdown :is(p, h1, h2, h3, h4, h5, h6, li, pre)[data-line], .markdown table[data-block]'

/** Whether a rendered block holds one of the file lines `from` to `to`. */
function holdsBlock(body: HTMLElement, from: number, to: number): boolean {
  return Array.from(body.querySelectorAll<HTMLElement>(BLOCKS)).some(({ dataset }) => {
    const lines = blockLines(dataset.block, dataset.line, dataset.lineEnd)
    return lines !== null && lines[0] <= to && from <= lines[1]
  })
}

/** Measures the pane body: which view it shows and, in the source view, where its lines are. */
export function measure(body: HTMLElement): Measured {
  const src = body.querySelector<HTMLElement>('.code .src[data-file-lines]')
  const view: View = src ? 'source' : body.querySelector('.markdown') ? 'rendered' : body.querySelector('.code, .csv, .media, .hex, .note, pre') ? 'other' : 'loading'
  const geometry: Geometry = { view, lineTop: 0, lineHeight: 0, clientHeight: body.clientHeight, scrollHeight: body.scrollHeight, scrollTop: body.scrollTop }
  if (view === 'rendered') geometry.holdsBlock = (from, to) => holdsBlock(body, from, to)
  const out: Measured = { geometry, metrics: null, paneWidth: body.clientWidth, paneHeight: body.clientHeight }
  if (!src) return out
  const box = body.getBoundingClientRect()
  const r = src.getBoundingClientRect()
  const cs = getComputedStyle(src)
  const fontSize = parseFloat(cs.fontSize) || 12
  const lineHeight = parseFloat(cs.lineHeight) || fontSize * 1.5
  const lineTop = r.top - box.top + body.scrollTop + (parseFloat(cs.paddingTop) || 0)
  const textLeft = r.left - box.left + body.scrollLeft + (parseFloat(cs.paddingLeft) || 0)
  const ctx = document.createElement('canvas').getContext('2d')
  let charWidth = fontSize * 0.6
  if (ctx) {
    ctx.font = cs.font || `${cs.fontSize} ${cs.fontFamily}`
    charWidth = ctx.measureText('0'.repeat(50)).width / 50 || charWidth
  }
  out.geometry = { ...geometry, lineTop, lineHeight }
  out.metrics = { lineTop, lineHeight, textLeft, charWidth, contentWidth: Math.max(body.scrollWidth, r.right - box.left + body.scrollLeft), paneWidth: body.clientWidth, paneHeight: body.clientHeight }
  return out
}

/** Where a snapshot of the pane body is cut: its client box in the window, and its image or video, if any. */
export function paneFrame(body: HTMLElement): SnapshotFrame | null {
  const b = body.getBoundingClientRect()
  const pane = { x: b.left + body.clientLeft, y: b.top + body.clientTop, width: body.clientWidth, height: body.clientHeight }
  const m = body.querySelector<HTMLElement>('.media img, .media video')?.getBoundingClientRect()
  const media = m ? { x: m.left, y: m.top, width: m.width, height: m.height } : null
  return snapshotFrame(pane, { width: window.innerWidth, height: window.innerHeight }, media)
}

/**
 * Connects a split pane's body to its model: registers the pane so the bridge can measure and scroll it, measures again
 * (once per animation frame) when the pane resizes, its text reloads or reflows (a preview font size change) or it
 * scrolls, and tells the store when a scroll was the owner's rather than the AI's or the layout's (`ownerScrolledBy`).
 */
export function usePaneControl(path: string | null, body: RefObject<HTMLDivElement | null>) {
  const model = useSyncExternalStore(subscribePanes, () => (path ? getPane(path) : null), () => null)
  const [measured, setMeasured] = useState<Measured | null>(null)
  useEffect(() => {
    const el = body.current
    if (!path || !el) return
    let frame = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const fontOf = () => parseFloat(getComputedStyle(el.querySelector('.code .src') ?? el).fontSize) || 0
    let watch: ScrollWatch = { height: el.scrollHeight, fontSize: fontOf(), ai: null }
    const ro = new ResizeObserver(() => later())
    const now = () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      frame = 0
      timer = undefined
      ro.observe(el.querySelector('.code') ?? el)
      watch = { ...watch, height: el.scrollHeight, fontSize: fontOf() }
      setMeasured(measure(el))
      paneViewChanged(path)
    }
    // The next frame, or 100 ms on, whichever comes first: a window the system throttles may not paint frames.
    const later = () => {
      if (frame || timer) return
      frame = requestAnimationFrame(now)
      timer = setTimeout(now, 100)
    }
    ro.observe(el)
    const mo = new MutationObserver(later)
    mo.observe(el, { childList: true, subtree: true })
    const onScroll = () => {
      const seen = { top: el.scrollTop, height: el.scrollHeight, fontSize: fontOf(), now: performance.now() }
      const { owner, next } = ownerScrolledBy(watch, seen)
      watch = next
      if (owner) paneOwnerScrolled(path)
      later()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    const unregister = registerPane(path, {
      geometry: () => measure(el).geometry,
      frame: () => paneFrame(el),
      scrollTo: (top, smooth) => {
        const to = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight))
        watch = { ...watch, ai: { from: el.scrollTop, to, until: performance.now() + AI_SCROLL_WINDOW_MS[smooth ? 'smooth' : 'instant'] } }
        el.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' })
        later()
      },
    })
    later()
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      ro.disconnect()
      mo.disconnect()
      el.removeEventListener('scroll', onScroll)
      unregister()
    }
  }, [path, body])
  return { model, measured }
}

/** The shapes of a split pane's overlay, laid out once per model and measurement for both layers. A highlight pulses
 *  when it is first drawn (only the source view draws them), not on later layouts. */
export function usePaneLayout(model: PaneModel | null, measured: Measured | null) {
  return useMemo(() => {
    if (!model) return { lines: [], pane: [] }
    const pulse = measured?.metrics ? freshHighlights(model.highlights, performance.now()) : undefined
    return layout(model, measured, pulse)
  }, [model, measured])
}
