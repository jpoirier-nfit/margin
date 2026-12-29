import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))

import { applyOp, emptyPane, loadedOf, PALETTE, reload, type PaneModel, type PaneOp } from '../lib/paneControl'
import { cellAt, cellOffsets, colourOf, freshHighlights, layout, MAX_CELL_CHARS, measure, OverlaySvg, PULSE_MS, type Measured } from './PaneOverlay'

const TEXT = 'fn main() {\n\tlet x = 1;\n}\n'
/** Line 1 at y 8, 18 px rows, text from x 40, 7 px cells, a 400 x 200 pane. */
const SOURCE: Measured = {
  geometry: { view: 'source', lineTop: 8, lineHeight: 18, clientHeight: 200, scrollHeight: 400, scrollTop: 0 },
  metrics: { lineTop: 8, lineHeight: 18, textLeft: 40, charWidth: 7, contentWidth: 600, paneWidth: 400, paneHeight: 200 },
  paneWidth: 400,
  paneHeight: 200,
}
const RENDERED: Measured = { ...SOURCE, geometry: { ...SOURCE.geometry, view: 'rendered' }, metrics: null }

const pane = (...ops: PaneOp[]): PaneModel =>
  ops.reduce((m, op) => applyOp(m, op, null).model, reload(emptyPane(), loadedOf(TEXT, TEXT.length, false, false)))
const hl = (id: string, line: number, more: object = {}): PaneOp => ({ op: 'highlight', id, line, toLine: line, startCol: null, endCol: null, colour: 'yellow', note: null, ...more })
const draw = (id: string, shape: 'arrow' | 'box' | 'underline' | 'polyline' | 'label', points: object[], more: object = {}): PaneOp =>
  ({ op: 'draw', id, shape, anchor: 'lines', points, colour: 'red', width: 2, text: null, ...more }) as PaneOp

const at = (text: string, col: number) => cellAt(cellOffsets(text), col)
const svg = (model: PaneModel, layer: 'lines' | 'pane', m: Measured = SOURCE) => renderToStaticMarkup(<OverlaySvg items={layout(model, m)[layer]} layer={layer} />)
const svg0 = (model: PaneModel, pulse: Set<string>) => renderToStaticMarkup(<OverlaySvg items={layout(model, SOURCE, pulse).lines} layer="lines" />)

describe('cellAt', () => {
  it('counts characters as cells, a tab to the next multiple of 8, and past the end one cell each', () => {
    expect(at('abc', 2)).toBe(2)
    expect(at('\tx', 1)).toBe(8)
    expect(at('ab\tx', 3)).toBe(8)
    expect(at('ab', 5)).toBe(5)
    expect(at('a\t', 5)).toBe(11)
    expect(at('abc', 1.5)).toBe(1.5)
    expect(at('é😀x', 2)).toBe(2)
    expect(at('', 3)).toBe(3)
  })

  it('expands tabs only in the first MAX_CELL_CHARS characters of a line, then counts one cell each', () => {
    const long = '\t'.repeat(MAX_CELL_CHARS + 10)
    expect(cellOffsets(long)).toHaveLength(MAX_CELL_CHARS + 1)
    expect(at(long, MAX_CELL_CHARS)).toBe(MAX_CELL_CHARS * 8)
    expect(at(long, MAX_CELL_CHARS + 5)).toBe(MAX_CELL_CHARS * 8 + 5)
  })

  it('walks a very long line only MAX_CELL_CHARS characters far', () => {
    let walked = 0
    const line = {
      length: 5_000_000,
      *[Symbol.iterator]() {
        for (let i = 0; i < 5_000_000; i++) {
          walked++
          yield 'a'
        }
      },
    } as unknown as string
    expect(cellOffsets(line)).toHaveLength(MAX_CELL_CHARS + 1)
    expect(walked).toBeLessThanOrEqual(MAX_CELL_CHARS + 1)
  })

  it('lays out 2,000 points on a 2 MB line and a column far past a short line without walking the text each time', () => {
    const line = 'x\t'.repeat(1_000_000)
    const text = `${line}\nshort`
    const points = Array.from({ length: 2000 }, (_, i) => ({ line: 1, col: (i * 50) % 100_000 }))
    const loaded = (m: PaneModel, op: PaneOp) => applyOp(m, op, null).model
    const start0 = reload(emptyPane(), loadedOf(text, text.length, false, false))
    const model = loaded(start0, draw('p', 'polyline', points))
    const far = loaded(start0, draw('far', 'arrow', [{ line: 2, col: 100_000 }, { line: 2, col: 99_999 }]))
    expect(model.drawings).toHaveLength(1)
    const start = performance.now()
    for (let i = 0; i < 20; i++) {
      layout({ ...model }, SOURCE)
      layout({ ...far }, SOURCE)
    }
    expect(performance.now() - start).toBeLessThan(1500)
    expect(layout(far, SOURCE).lines[0]).toMatchObject({ kind: 'path', key: 'd:far', d: expect.stringMatching(new RegExp(`^M${40 + 100_000 * 7} `)) })
  })
})

describe('layout', () => {
  it('puts a line highlight on its rows across the text, with a bar, from real line geometry', () => {
    const { lines, pane: fixed } = layout(pane(hl('h', 2, { toLine: 3 })), SOURCE)
    expect(lines[0]).toMatchObject({ kind: 'rect', key: 'h:h', x: 36, y: 8 + 18, w: 600 - 36, h: 36, colour: PALETTE.yellow })
    expect(lines[1]).toMatchObject({ key: 'h:h:bar', w: 3, h: 36 })
    expect(fixed).toEqual([])
  })

  it('puts a span highlight on its characters, a tab counted in cells, and its note after the line', () => {
    const { lines } = layout(pane(hl('s', 2, { startCol: 2, endCol: 4, note: 'x is set here' })), SOURCE)
    // Line 2 is "\tlet x = 1;": column 1 is the tab (cells 0-8), columns 2-4 are "let" (cells 8-11).
    expect(lines[0]).toMatchObject({ key: 'h:s', x: 40 + 8 * 7, w: 3 * 7, y: 26, h: 18 })
    const note = lines.find((i) => i.kind === 'text')!
    expect(note).toMatchObject({ key: 'h:s:note', text: 'x is set here' })
    expect(note.kind === 'text' && note.x).toBeGreaterThan(40 + 18 * 7)
  })

  it('draws an arrow between line points with a head at the end, and a box over whole lines', () => {
    const { lines } = layout(pane(draw('a', 'arrow', [{ line: 1, col: 0 }, { line: 3, col: 2 }]), draw('b', 'box', [{ line: 1, col: 0 }, { line: 2, col: 0 }], { colour: 'blue' })), SOURCE)
    const [shaft, tip, box] = lines
    expect(shaft).toMatchObject({ kind: 'path', key: 'd:a', colour: PALETTE.red, width: 2, fill: false })
    expect(shaft.kind === 'path' && shaft.d.startsWith('M40 17L')).toBe(true)
    expect(tip).toMatchObject({ kind: 'path', key: 'd:a:head', fill: true })
    expect(tip.kind === 'path' && tip.d.startsWith('M54 53')).toBe(true)
    expect(box).toMatchObject({ kind: 'rect', key: 'd:b', x: 36, y: 8, w: 560, h: 36, fill: 0, stroke: 2, colour: PALETTE.blue })
  })

  it('underlines a whole line or a part of it, and draws a polyline through its points', () => {
    const { lines } = layout(pane(
      draw('u', 'underline', [{ line: 1, col: 0 }, { line: 1, col: 0 }]),
      draw('v', 'underline', [{ line: 1, col: 3 }, { line: 1, col: 7 }]),
      draw('p', 'polyline', [{ line: 1, col: 0 }, { line: 2, col: 1 }, { line: 3, col: 0 }]),
    ), SOURCE)
    expect(lines.map((i) => (i.kind === 'path' ? i.d : ''))).toEqual(['M40 25L117 25', 'M61 25L89 25', 'M40 17L96 35L40 53'])
  })

  it('anchors pane shapes to the pane, and draws no line anchors outside the source view', () => {
    const model = pane(
      { op: 'draw', id: 'l', shape: 'label', anchor: 'pane', points: [{ x: 0.5, y: 0.25 }], colour: 'green', width: 2, text: 'look here' },
      hl('h', 1),
      draw('a', 'arrow', [{ line: 1, col: 0 }, { line: 2, col: 0 }]),
    )
    const source = layout(model, SOURCE)
    expect(source.pane.find((i) => i.kind === 'text')).toMatchObject({ x: 204, text: 'look here' })
    expect(source.lines.length).toBeGreaterThan(0)
    const rendered = layout(model, RENDERED)
    expect(rendered.lines).toEqual([])
    expect(rendered.pane.map((i) => i.key)).toEqual(['d:l:bg', 'd:l'])
    expect(layout(model, null)).toEqual({ lines: [], pane: [] })
  })

  it('maps only palette names to colours: anything else draws grey', () => {
    expect(colourOf('purple')).toBe(PALETTE.purple)
    for (const bad of ['#ff0000', 'url(javascript:alert(1))', 'toString', '__proto__', 'constructor']) expect(colourOf(bad)).toBe(PALETTE.grey)
    const forged: PaneModel = { ...pane(), highlights: [{ id: 'f', line: 1, toLine: 1, startCol: null, endCol: null, colour: 'url(x)' as never, note: null }] }
    const html = svg(forged, 'lines')
    expect(html).not.toContain('url(x)')
    expect(html).toContain(PALETTE.grey)
  })
})

describe('measure', () => {
  it('says which file lines of a rendered pane a block holds, and nothing of the kind elsewhere', () => {
    const blocks = [{ line: '1', lineEnd: '1' }, { line: '4', lineEnd: '4', block: '3 5' }, { block: '7 9' }].map((dataset) => ({ dataset }))
    const body = (shown: string) => ({ querySelector: (sel: string) => (sel === shown ? {} : null), querySelectorAll: () => blocks }) as unknown as HTMLElement
    const { geometry } = measure(body('.markdown'))
    expect(geometry.view).toBe('rendered')
    expect([[1, 1], [2, 2], [3, 3], [5, 6], [6, 6], [6, 20], [10, 10]].map(([from, to]) => geometry.holdsBlock?.(from, to))).toEqual([true, false, true, true, false, true, false])
    expect(measure(body('.code, .csv, .media, .hex, .note, pre')).geometry).toMatchObject({ view: 'other' })
    expect(measure(body('.code, .csv, .media, .hex, .note, pre')).geometry.holdsBlock).toBeUndefined()
  })
})

describe('pulse', () => {
  it('pulses a new highlight once, and not an existing one on a later render', () => {
    const seen = new WeakMap()
    const first = pane(hl('a', 1))
    const pulse0 = freshHighlights(first.highlights, 0, seen)
    expect([...pulse0]).toEqual(['a'])
    expect(svg0(first, pulse0)).toContain('class="pane-pulse"')

    // A second highlight arrives after the first one's pulse ended: only the new one pulses.
    const second = applyOp(first, hl('b', 2), null).model
    const pulse1 = freshHighlights(second.highlights, PULSE_MS + 10, seen)
    expect([...pulse1]).toEqual(['b'])
    const { lines } = layout(second, SOURCE, pulse1)
    expect(lines.filter((i) => i.pulse).map((i) => i.key)).toEqual(['h:b', 'h:b:bar'])
    expect(lines.filter((i) => i.key.startsWith('h:a')).every((i) => !i.pulse)).toBe(true)

    // Re-rendering the same model later pulses nothing; asking twice in one render gives the same answer.
    expect(freshHighlights(second.highlights, PULSE_MS + 20, seen).has('b')).toBe(true)
    expect(freshHighlights(second.highlights, 3 * PULSE_MS, seen).size).toBe(0)
    expect(svg0(second, freshHighlights(second.highlights, 3 * PULSE_MS, seen))).not.toContain('pane-pulse')
  })

  it('pulses a highlight the AI replaces under the same id', () => {
    const seen = new WeakMap()
    const first = pane(hl('a', 1))
    freshHighlights(first.highlights, 0, seen)
    const moved = applyOp(first, hl('a', 3), null).model
    expect([...freshHighlights(moved.highlights, 5 * PULSE_MS, seen)]).toEqual(['a'])
  })
})

describe('OverlaySvg', () => {
  it('renders notes and labels as text, never as markup', () => {
    const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>'
    const model = pane(hl('h', 1, { note: evil }), { op: 'draw', id: 'l', shape: 'label', anchor: 'lines', points: [{ line: 2, col: 0 }], colour: 'red', width: 2, text: '<b>bold</b>' })
    const html = svg(model, 'lines')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;')
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<b>')
    expect(html).not.toContain('<img')
  })

  it('draws each layer in its own svg that ignores the pointer, and nothing without shapes', () => {
    const model = pane(hl('h', 1), { op: 'draw', id: 'p', shape: 'polyline', anchor: 'pane', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], colour: 'blue', width: 3, text: null })
    const lines = svg(model, 'lines')
    const fixed = svg(model, 'pane')
    expect(lines).toContain('class="pane-overlay pane-overlay-lines"')
    expect(lines).toContain('aria-hidden="true"')
    expect(lines).toContain('<rect')
    expect(lines).not.toContain('<path')
    expect(fixed).toContain('class="pane-overlay pane-overlay-pane"')
    expect(fixed).toContain('d="M0 0L400 200"')
    expect(svg(pane(), 'lines')).toBe('')
  })
})
