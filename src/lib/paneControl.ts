/**
 * AI pane control: the overlay model of a split pane the AI opened and the pure rules that change it. The backend
 * (`pane_control.rs`) checked every argument; this applies the operations to the model against what the pane loaded
 * and its measured geometry, enforces the per-pane caps, and reports each operation's status. Nothing here touches
 * the DOM: `PaneOverlay.tsx` measures and draws, `paneControlStore.ts` holds the models.
 */

export type Colour = 'yellow' | 'green' | 'blue' | 'red' | 'purple' | 'grey'
/** The named colours an operation may use (`PALETTE` in `pane_control.rs` lists the same names). */
export const PALETTE: Record<Colour, string> = {
  yellow: '#e3b341',
  green: '#3fb950',
  blue: '#58a6ff',
  red: '#f85149',
  purple: '#bc8cff',
  grey: '#8b949e',
}
/** The most a pane holds; one more is refused. */
export const PANE_CAPS = { highlights: 100, drawings: 200, points: 2000 } as const
export const MAX_NOTICES = 10
/** Columns a tab advances to, as the code view's `tab-size`. */
export const TAB_SIZE = 8

export type LinePoint = { line: number; col: number }
export type PanePoint = { x: number; y: number }
export type Point = LinePoint | PanePoint
export type Shape = 'arrow' | 'box' | 'underline' | 'polyline' | 'label'
export type ScrollTarget = { to: 'line'; line: number } | { to: 'fraction'; fraction: number } | { to: 'top' } | { to: 'bottom' }

/** One operation, as the `bridge-pane` event carries it. */
export type PaneOp =
  | { op: 'scroll'; target: ScrollTarget; smooth: boolean }
  | { op: 'highlight'; id: string; line: number; toLine: number; startCol: number | null; endCol: number | null; colour: Colour; note: string | null }
  | { op: 'clear_highlights'; id: string | null }
  | { op: 'draw'; id: string; shape: Shape; anchor: 'lines' | 'pane'; points: Point[]; colour: Colour; width: number; text: string | null }
  | { op: 'clear_drawings'; id: string | null }

export interface Highlight {
  id: string
  line: number
  toLine: number
  startCol: number | null
  endCol: number | null
  colour: Colour
  note: string | null
}

export interface Drawing {
  id: string
  shape: Shape
  anchor: 'lines' | 'pane'
  points: Point[]
  colour: Colour
  width: number
  text: string | null
}

/** The text the pane loaded: the file size and modification time (ms, 0 when unknown), the FNV-1a hash of the text,
 *  and its lines (empty for a binary file). */
export interface Loaded {
  size: number
  mtimeMs: number
  hash: string
  truncated: boolean
  lines: readonly string[]
  /** Characters per line. */
  lengths: readonly number[]
}

/** A notice and the generation it was stamped with: a drive result says which generations it carried, and only those
 *  are cleared once the bridge took it. */
export interface Notice {
  text: string
  gen: number
}

export interface PaneModel {
  highlights: Highlight[]
  drawings: Drawing[]
  loaded: Loaded | null
  /** What changed under the pane since the last drive call: overlays dropped on reload, the owner's scroll. */
  notices: Notice[]
  ownerScrolled: boolean
  /** The generation of the owner's last scroll, while `ownerScrolled`. */
  scrolledGen: number
  /** The last generation stamped on this model. */
  gen: number
}

export const emptyPane = (): PaneModel => ({ highlights: [], drawings: [], loaded: null, notices: [], ownerScrolled: false, scrolledGen: 0, gen: 0 })

export type View = 'source' | 'rendered' | 'other' | 'loading'

/** The pane's scroll geometry in CSS pixels. `lineTop` (the top of line 1 in the scrolled content) and `lineHeight`
 *  mean something only in the `source` view, where every line is one row: the code view never wraps. */
export interface Geometry {
  view: View
  lineTop: number
  lineHeight: number
  clientHeight: number
  scrollHeight: number
  scrollTop: number
  /** Only in the `rendered` view: whether a block holds one of these file lines. A blank line, a rule or a comment has
   *  none. */
  holdsBlock?: (from: number, to: number) => boolean
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** Where a snapshot of a pane is cut from the window, and where the pane's image or video is drawn in it. */
export interface SnapshotFrame {
  /** The pane's client box in CSS pixels from the window's top left: the box pane-anchored points are fractions of. */
  pane: Box
  /** The part of `pane` inside the window, in the same units: what the snapshot shows. */
  shown: Box
  /** The drawn image or video in CSS pixels from the pane's top left, and as fractions of the pane (the units of a
   *  pane-anchored point); it may reach past the pane when zoomed. Null when the pane shows none. */
  image: (Box & { fraction: Box }) | null
}

const r2 = (n: number) => Math.round(n * 100) / 100
const r4 = (n: number) => Math.round(n * 10000) / 10000
const finite = (b: Box) => [b.x, b.y, b.width, b.height].every(Number.isFinite)

/**
 * The snapshot frame of a pane whose client box is `pane` (window CSS pixels) in a window of `viewport`, with its media
 * element's box `media` (window CSS pixels, or null). Null when the pane has no size or none of it is in the window.
 */
export function snapshotFrame(pane: Box, viewport: { width: number; height: number }, media: Box | null): SnapshotFrame | null {
  if (!finite(pane) || pane.width <= 0 || pane.height <= 0) return null
  const left = Math.max(0, pane.x)
  const top = Math.max(0, pane.y)
  const right = Math.min(viewport.width, pane.x + pane.width)
  const bottom = Math.min(viewport.height, pane.y + pane.height)
  if (right <= left || bottom <= top) return null
  const shown = { x: r2(left), y: r2(top), width: r2(right - left), height: r2(bottom - top) }
  let image: SnapshotFrame['image'] = null
  if (media && finite(media) && media.width > 0 && media.height > 0) {
    const x = media.x - pane.x
    const y = media.y - pane.y
    image = {
      x: r2(x),
      y: r2(y),
      width: r2(media.width),
      height: r2(media.height),
      fraction: { x: r4(x / pane.width), y: r4(y / pane.height), width: r4(media.width / pane.width), height: r4(media.height / pane.height) },
    }
  }
  return { pane: { x: r2(pane.x), y: r2(pane.y), width: r2(pane.width), height: r2(pane.height) }, shown, image }
}

export type Status = 'applied' | 'replaced' | 'cleared' | 'clamped' | 'not_shown' | 'refused' | 'skipped'
export interface OpResult {
  status: Status
  reason: string | null
}

/** The view a file opens in when its type alone says it has no line rows: Markdown renders, CSV and TSV show a table.
 *  JSON depends on its text (pretty-printed or not), so it waits for the pane to be measured. */
export function expectedView(kind: string): View | null {
  if (kind === 'markdown') return 'rendered'
  if (kind === 'csv') return 'other'
  return null
}

export const totalLines = (m: PaneModel): number | null => (m.loaded ? m.loaded.lengths.length : null)

/** FNV-1a, 32 bits, over the UTF-8 bytes of `text`: `fnv1a32` in `pane_control.rs` hashes the same way. */
export function fnv1a32(text: string): string {
  let h = 0x811c9dc5
  for (const b of new TextEncoder().encode(text)) h = Math.imul(h ^ b, 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** What the pane loaded, from the text the preview read (`binary` text has no lines). */
export function loadedOf(content: string, size: number, truncated: boolean, binary: boolean, mtimeMs = 0): Loaded {
  const lines = binary ? [] : content.split('\n')
  return { size, mtimeMs, hash: fnv1a32(binary ? '' : content), truncated, lines, lengths: lines.map((l) => [...l].length) }
}

const refused = (reason: string): OpResult => ({ status: 'refused', reason })

/** The text lines a line-anchored operation needs, or why there are none. */
function linesOf(m: PaneModel): number | string {
  const total = totalLines(m)
  if (total === null) return 'the pane has not loaded its file yet; try again in a moment'
  if (total === 0) return 'the pane shows no text lines (a binary or media file); anchor to the pane instead'
  return total
}

const maxTop = (g: Geometry) => Math.max(0, g.scrollHeight - g.clientHeight)

/** Where a scroll lands, clamped to the file and to how far the pane can scroll. */
export function scrollTo(m: PaneModel, target: ScrollTarget, g: Geometry | null): { top: number; result: OpResult } {
  if (!g || g.clientHeight <= 0) return { top: 0, result: refused('the pane is not on screen') }
  const max = maxTop(g)
  if (target.to === 'top') return { top: 0, result: { status: 'applied', reason: null } }
  if (target.to === 'bottom') return { top: max, result: { status: 'applied', reason: null } }
  if (target.to === 'fraction') return { top: target.fraction * max, result: { status: 'applied', reason: null } }
  const total = linesOf(m)
  if (typeof total === 'string') return { top: 0, result: refused(total) }
  const reasons: string[] = []
  let line = target.line
  if (line > total) {
    reasons.push(`line ${line} is past the end of the file (${total} lines); scrolled to line ${total}`)
    line = total
  }
  let top: number
  if (g.view === 'source') top = line === 1 ? 0 : g.lineTop + (line - 1) * g.lineHeight
  else {
    top = total > 1 ? ((line - 1) / (total - 1)) * max : 0
    reasons.push(`the pane shows ${g.view === 'rendered' ? 'rendered Markdown' : 'no line view'}, so the line's place is estimated`)
  }
  const clamped = line !== target.line
  if (top > max) {
    reasons.push(`the end of the file stops line ${line} from reaching the top of the pane`)
    top = max
    return { top, result: { status: 'clamped', reason: reasons.join('; ') } }
  }
  return { top, result: { status: clamped ? 'clamped' : 'applied', reason: reasons.length ? reasons.join('; ') : null } }
}

/** The lines on screen with the pane scrolled to `top`; estimated from the scroll position outside the source view. */
export function visibleLines(total: number | null, g: Geometry, top: number): { fromLine: number; toLine: number; approximate: boolean } | null {
  if (!total || g.clientHeight <= 0) return null
  const clamp = (n: number) => Math.min(total, Math.max(1, n))
  if (g.view === 'source' && g.lineHeight > 0) {
    const fromLine = clamp(Math.floor((top - g.lineTop) / g.lineHeight) + 1)
    return { fromLine, toLine: Math.max(fromLine, clamp(Math.ceil((top + g.clientHeight - g.lineTop) / g.lineHeight))), approximate: false }
  }
  const h = Math.max(g.scrollHeight, 1)
  const fromLine = clamp(Math.floor((top / h) * total) + 1)
  return { fromLine, toLine: Math.max(fromLine, clamp(Math.ceil(((top + g.clientHeight) / h) * total))), approximate: true }
}

function addHighlight(m: PaneModel, op: Extract<PaneOp, { op: 'highlight' }>): [PaneModel, OpResult] {
  const total = linesOf(m)
  if (typeof total === 'string') return [m, refused(total)]
  if (m.drawings.some((d) => d.id === op.id)) return [m, refused(`id "${op.id}" is a drawing; use another id or clear it with margin_pane_draw`)]
  if (op.line > total) return [m, refused(`line ${op.line} is past the end of the file (${total} lines)`)]
  const at = m.highlights.findIndex((h) => h.id === op.id)
  if (at < 0 && m.highlights.length >= PANE_CAPS.highlights)
    return [m, refused(`the pane holds at most ${PANE_CAPS.highlights} highlights; clear one first`)]
  const reasons: string[] = []
  let toLine = op.toLine
  if (toLine > total) {
    reasons.push(`to_line ${toLine} is past the end of the file; clamped to ${total}`)
    toLine = total
  }
  let { startCol, endCol } = op
  if (startCol !== null && endCol !== null) {
    const len = m.loaded!.lengths[op.line - 1]
    if (startCol > len) return [m, refused(`start_col ${startCol} is past the end of line ${op.line} (${len} characters)`)]
    if (endCol > len) {
      reasons.push(`end_col ${endCol} is past the end of line ${op.line}; clamped to ${len}`)
      endCol = len
    }
  }
  const h: Highlight = { id: op.id, line: op.line, toLine, startCol, endCol, colour: op.colour, note: op.note }
  const highlights = at < 0 ? [...m.highlights, h] : m.highlights.map((x, i) => (i === at ? h : x))
  const status: Status = reasons.length ? 'clamped' : at < 0 ? 'applied' : 'replaced'
  if (at >= 0 && reasons.length) reasons.push('replaced the highlight with this id')
  return [{ ...m, highlights }, { status, reason: reasons.length ? reasons.join('; ') : null }]
}

export const pointsIn = (ds: readonly Drawing[]) => ds.reduce((n, d) => n + d.points.length, 0)
const isLinePoint = (p: Point): p is LinePoint => 'line' in p

function addDrawing(m: PaneModel, op: Extract<PaneOp, { op: 'draw' }>): [PaneModel, OpResult] {
  if (op.anchor === 'lines') {
    const total = linesOf(m)
    if (typeof total === 'string') return [m, refused(total)]
    const past = op.points.findIndex((p) => isLinePoint(p) && p.line > total)
    if (past >= 0) return [m, refused(`points[${past}].line ${(op.points[past] as LinePoint).line} is past the end of the file (${total} lines)`)]
  }
  if (m.highlights.some((h) => h.id === op.id)) return [m, refused(`id "${op.id}" is a highlight; use another id or clear it with margin_pane_highlight`)]
  const at = m.drawings.findIndex((d) => d.id === op.id)
  if (at < 0 && m.drawings.length >= PANE_CAPS.drawings) return [m, refused(`the pane holds at most ${PANE_CAPS.drawings} drawings; clear one first`)]
  const others = m.drawings.filter((_, i) => i !== at)
  const used = pointsIn(others)
  if (used + op.points.length > PANE_CAPS.points)
    return [m, refused(`the pane holds at most ${PANE_CAPS.points} points in all its drawings; ${used} are used and this one has ${op.points.length}`)]
  const d: Drawing = { id: op.id, shape: op.shape, anchor: op.anchor, points: op.points, colour: op.colour, width: op.width, text: op.text }
  const drawings = at < 0 ? [...m.drawings, d] : m.drawings.map((x, i) => (i === at ? d : x))
  return [{ ...m, drawings }, { status: at < 0 ? 'applied' : 'replaced', reason: null }]
}

function clear<K extends 'highlights' | 'drawings'>(m: PaneModel, key: K, id: string | null, what: string): [PaneModel, OpResult] {
  const list = m[key] as { id: string }[]
  if (id === null) return [{ ...m, [key]: [] }, { status: 'cleared', reason: `${list.length} cleared` }]
  if (!list.some((x) => x.id === id)) return [m, refused(`no ${what} with id "${id}"`)]
  return [{ ...m, [key]: list.filter((x) => x.id !== id) }, { status: 'cleared', reason: null }]
}

const NO_LINE_ROWS = { rendered: 'rendered Markdown', other: "a view without the file's own lines (a table, formatted text, hex or media)" } as const

/** The view the pane shows; before it is measured, `expected` (from the file's type) stands in for it. */
const viewOf = (g: Geometry | null, expected: View | null) => (g && g.view !== 'loading' ? g.view : expected)
const because = (result: OpResult, status: Status, why: string): OpResult => ({ status, reason: result.reason ? `${result.reason}; ${why}` : why })

/** A line highlight or line-anchored shape the model keeps but the pane cannot draw, because its view has no line rows:
 *  `not_shown`, with why. */
function shownOrKept(result: OpResult, g: Geometry | null, lineAnchored: boolean, expected: View | null): OpResult {
  const view = viewOf(g, expected)
  if (!lineAnchored || (view !== 'rendered' && view !== 'other') || result.status === 'refused') return result
  return because(result, 'not_shown', `kept, but the pane shows ${NO_LINE_ROWS[view]}, so it is not drawn; line overlays draw over the file's own lines (for Markdown, once the owner clicks Source)`)
}

/** A highlight in rendered Markdown marks the whole blocks that hold its lines, and its result says so. Lines that no
 *  block holds have nothing to mark: `not_shown`. Every other view is as `shownOrKept` says. */
function highlightShown(result: OpResult, op: Extract<PaneOp, { op: 'highlight' }>, g: Geometry | null, expected: View | null): OpResult {
  if (viewOf(g, expected) !== 'rendered' || result.status === 'refused') return shownOrKept(result, g, true, expected)
  if (g?.view !== 'rendered') return because(result, result.status, 'to be shown on a rendered block: the pane opens as rendered Markdown, which marks the whole block, in one colour')
  if (g.holdsBlock && !g.holdsBlock(op.line, op.toLine))
    return because(result, 'not_shown', 'kept, but no rendered block holds these lines (blank, a rule or a comment), so it is not drawn in rendered Markdown')
  return because(result, result.status, 'shown on a rendered block: the pane shows rendered Markdown, which marks the whole block, in one colour')
}

/** Applies one operation. A scroll changes no model; its landing place comes back as `top`. */
export function applyOp(m: PaneModel, op: PaneOp, g: Geometry | null, expected: View | null = null): { model: PaneModel; result: OpResult; top?: number } {
  switch (op.op) {
    case 'scroll': {
      const { top, result } = scrollTo(m, op.target, g)
      return result.status === 'refused' ? { model: m, result } : { model: m, result, top }
    }
    case 'highlight': {
      const [model, result] = addHighlight(m, op)
      return { model, result: highlightShown(result, op, g, expected) }
    }
    case 'clear_highlights': {
      const [model, result] = clear(m, 'highlights', op.id, 'highlight')
      return { model, result }
    }
    case 'draw': {
      const [model, result] = addDrawing(m, op)
      return { model, result: shownOrKept(result, g, op.anchor === 'lines', expected) }
    }
    case 'clear_drawings': {
      const [model, result] = clear(m, 'drawings', op.id, 'drawing')
      return { model, result }
    }
    default:
      return { model: m, result: refused('unknown operation') }
  }
}

/** Applies `ops` in order. With `stopOnError` the first refused one skips the rest. The last scroll that applied
 *  decides where the pane lands (`scroll`). `expected` is the view the file's type opens in, used until the pane is
 *  measured (`expectedView`). */
export function applyOps(m: PaneModel, ops: readonly PaneOp[], g: Geometry | null, stopOnError: boolean, expected: View | null = null) {
  let model = m
  let scroll: { top: number; smooth: boolean } | null = null
  const results: OpResult[] = []
  let stopped = false
  for (const op of ops) {
    if (stopped) {
      results.push({ status: 'skipped', reason: 'an earlier operation was refused and stop_on_error is on' })
      continue
    }
    const r = applyOp(model, op, g, expected)
    model = r.model
    results.push(r.result)
    if (r.top !== undefined && op.op === 'scroll') scroll = { top: r.top, smooth: op.smooth }
    if (r.result.status === 'refused' && stopOnError) stopped = true
  }
  return { model, results, scroll }
}

/** `texts` as notices of a new generation, keeping the last `MAX_NOTICES`. */
function stamped(m: PaneModel, texts: readonly string[]): Pick<PaneModel, 'notices' | 'gen'> {
  if (!texts.length) return { notices: m.notices, gen: m.gen }
  const gen = m.gen + 1
  return { gen, notices: [...m.notices, ...texts.map((text) => ({ text, gen }))].slice(-MAX_NOTICES) }
}

export const OWNER_SCROLL_NOTICE = 'the owner scrolled the pane; visible says where it is now'

/** The pane loaded its file (again). When the text changed, highlights and line-anchored drawings whose lines no
 *  longer exist are dropped, each with a notice; the others keep their line numbers. A span highlight whose line got
 *  shorter than its start is dropped, and one whose end is past the line is cut to it, each with a notice. */
export function reload(m: PaneModel, loaded: Loaded): PaneModel {
  if (m.loaded && m.loaded.hash === loaded.hash && m.loaded.size === loaded.size) return { ...m, loaded }
  const total = loaded.lengths.length
  const notices: string[] = []
  const highlights: Highlight[] = []
  for (const h of m.highlights) {
    if (h.toLine > total) {
      notices.push(`highlight "${h.id}" dropped: line ${h.toLine} is gone after the file reloaded (${total} lines)`)
      continue
    }
    const len = loaded.lengths[h.line - 1]
    if (h.startCol !== null && h.endCol !== null && h.endCol > len) {
      if (h.startCol > len) {
        notices.push(`highlight "${h.id}" dropped: line ${h.line} has ${len} characters after the file reloaded, fewer than start_col ${h.startCol}`)
        continue
      }
      notices.push(`highlight "${h.id}" cut to end_col ${len}: line ${h.line} is shorter after the file reloaded`)
      highlights.push({ ...h, endCol: len })
    } else highlights.push(h)
  }
  const drawings = m.drawings.filter((d) => {
    const last = d.anchor === 'lines' ? Math.max(...d.points.filter(isLinePoint).map((p) => p.line)) : 0
    if (last <= total) return true
    notices.push(`drawing "${d.id}" dropped: line ${last} is gone after the file reloaded (${total} lines)`)
    return false
  })
  return { ...m, loaded, highlights, drawings, ...stamped(m, notices) }
}

/** The owner scrolled the pane: the next drive result says so. Once a result carried generations up to `carried`, a
 *  scroll it already reported is stamped again, so clearing that result does not wipe this one. */
export function ownerScroll(m: PaneModel, carried = 0): PaneModel {
  if (m.ownerScrolled && m.scrolledGen > carried) return m
  const { notices, gen } = stamped({ ...m, notices: m.notices.filter((n) => n.text !== OWNER_SCROLL_NOTICE) }, [OWNER_SCROLL_NOTICE])
  return { ...m, notices, gen, ownerScrolled: true, scrolledGen: gen }
}

/** How long the scroll events of a scroll the AI asked for may keep arriving: a smooth scroll animates, and a window the
 *  system throttles delivers late. */
export const AI_SCROLL_WINDOW_MS = { instant: 1000, smooth: 3000 } as const

/** What the pane's scroll watcher remembers between scroll events. */
export interface ScrollWatch {
  /** The content height and text size it last saw, at a scroll event or a measurement. */
  height: number
  fontSize: number
  /** The scroll the AI asked for: where the pane was, where it lands, and until when its events may arrive. */
  ai: { from: number; to: number; until: number } | null
}

export interface ScrollSeen {
  top: number
  height: number
  fontSize: number
  now: number
}

/**
 * Whether a scroll event was the owner's, and what to remember for the next one. A scroll that comes with a change of
 * content height or text size is the layout's: a reload that shortened the file clamps the position, and a font size
 * change keeps the reading position. One between where the AI's scroll started and where it lands (within 1 px), before
 * its window ends, is the AI's, and reaching the landing place ends it. Anything else is the owner's.
 */
export function ownerScrolledBy(w: ScrollWatch, seen: ScrollSeen): { owner: boolean; next: ScrollWatch } {
  const size = { height: seen.height, fontSize: seen.fontSize }
  if (Math.abs(seen.height - w.height) > 1 || seen.fontSize !== w.fontSize) return { owner: false, next: { ...size, ai: w.ai } }
  const ai = w.ai
  if (ai && seen.now <= ai.until && seen.top >= Math.min(ai.from, ai.to) - 1 && seen.top <= Math.max(ai.from, ai.to) + 1)
    return { owner: false, next: { ...size, ai: Math.abs(seen.top - ai.to) <= 1 ? null : ai } }
  return { owner: true, next: { ...size, ai: null } }
}

const carriedBy = (gen: number, from: number, upTo: number) => gen > from && gen <= upTo

/** Once the bridge took a drive result that carried the generations after `from` up to `upTo`, those notices and that
 *  owner scroll start over; anything stamped before (another result carries it) or after stays. */
export function told(m: PaneModel, from: number, upTo: number): PaneModel {
  const notices = m.notices.filter((n) => !carriedBy(n.gen, from, upTo))
  const ownerScrolled = m.ownerScrolled && !carriedBy(m.scrolledGen, from, upTo)
  return notices.length === m.notices.length && ownerScrolled === m.ownerScrolled ? m : { ...m, notices, ownerScrolled }
}

const lineSpan = (d: Drawing): { line: number | null; toLine: number | null } => {
  const lines = d.points.filter(isLinePoint).map((p) => p.line)
  return lines.length ? { line: Math.min(...lines), toLine: Math.max(...lines) } : { line: null, toLine: null }
}

/** The model as the backend stores it (`PaneModel` in `pane_control.rs`): no line text, no point coordinates; only
 *  the notices and owner scroll stamped after generation `from`. */
export function paneReport(path: string, m: PaneModel, g: Geometry | null, seq: number, top = g?.scrollTop ?? 0, from = 0) {
  const total = totalLines(m)
  const max = g ? maxTop(g) : 0
  return {
    path,
    seq,
    view: m.loaded ? (g?.view ?? 'other') : 'loading',
    totalLines: total,
    visible: g ? visibleLines(total, g, top) : null,
    scrollFraction: max > 0 ? Math.min(1, Math.max(0, top / max)) : 0,
    loaded: m.loaded ? { size: m.loaded.size, mtimeMs: m.loaded.mtimeMs, hash: m.loaded.hash, truncated: m.loaded.truncated } : null,
    highlights: m.highlights.map((h) => ({ id: h.id, line: h.line, toLine: h.toLine, startCol: h.startCol, endCol: h.endCol, colour: h.colour })),
    drawings: m.drawings.map((d) => ({ id: d.id, shape: d.shape, anchor: d.anchor, colour: d.colour, ...lineSpan(d), points: d.points.length })),
    points: pointsIn(m.drawings),
    caps: PANE_CAPS,
    ownerScrolled: m.ownerScrolled && m.scrolledGen > from,
    notices: m.notices.filter((n) => n.gen > from).map((n) => n.text),
  }
}
export type PaneReport = ReturnType<typeof paneReport>
