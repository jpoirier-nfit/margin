import { describe, expect, it } from 'vitest'
import {
  AI_SCROLL_WINDOW_MS, applyOp, expectedView, OWNER_SCROLL_NOTICE, applyOps, ownerScrolledBy, emptyPane, fnv1a32, loadedOf, ownerScroll, PANE_CAPS, paneReport, reload, snapshotFrame, told, visibleLines,
  type Geometry, type PaneModel, type PaneOp, type ScrollWatch,
} from './paneControl'

const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n')
const loadedPane = (text = TEN): PaneModel => reload(emptyPane(), loadedOf(text, text.length, false, false))
/** A source view: line 1 starts 8 px down, 18 px rows, a 90 px window (5 rows) over 10 lines. */
const geo = (over: Partial<Geometry> = {}): Geometry => ({
  view: 'source', lineTop: 8, lineHeight: 18, clientHeight: 90, scrollHeight: 8 + 10 * 18 + 8, scrollTop: 0, ...over,
})
const hl = (id: string, line: number, more: Partial<Extract<PaneOp, { op: 'highlight' }>> = {}): PaneOp => ({
  op: 'highlight', id, line, toLine: line, startCol: null, endCol: null, colour: 'yellow', note: null, ...more,
})
const arrow = (id: string, from: number, to: number): PaneOp => ({
  op: 'draw', id, shape: 'arrow', anchor: 'lines', points: [{ line: from, col: 0 }, { line: to, col: 4 }], colour: 'red', width: 2, text: null,
})
const poly = (id: string, n: number): PaneOp => ({
  op: 'draw', id, shape: 'polyline', anchor: 'pane', points: Array.from({ length: n }, (_, i) => ({ x: (i % 10) / 10, y: 0.5 })), colour: 'blue', width: 1, text: null,
})
const texts = (m: PaneModel) => m.notices.map((n) => n.text)
const scroll = (target: Extract<PaneOp, { op: 'scroll' }>['target'], smooth = false): PaneOp => ({ op: 'scroll', target, smooth })

describe('snapshotFrame', () => {
  const win = { width: 1200, height: 800 }
  const pane = { x: 600, y: 40, width: 400, height: 300 }

  it('places the drawn image in the pane in pixels and in the fractions a pane-anchored point uses', () => {
    const f = snapshotFrame(pane, win, { x: 700, y: 115, width: 200, height: 150 })
    expect(f).toEqual({
      pane,
      shown: pane,
      image: { x: 100, y: 75, width: 200, height: 150, fraction: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } },
    })
  })

  it('has no image for a pane without one, and keeps a zoomed image that reaches past the pane', () => {
    expect(snapshotFrame(pane, win, null)?.image).toBeNull()
    expect(snapshotFrame(pane, win, { x: 0, y: 0, width: 0, height: 10 })?.image).toBeNull()
    expect(snapshotFrame(pane, win, { x: 500, y: 40, width: 800, height: 300 })?.image?.fraction).toEqual({ x: -0.25, y: 0, width: 2, height: 1 })
  })

  it('cuts the shown part to the window and is null for a pane with no size or off screen', () => {
    expect(snapshotFrame({ ...pane, x: 1000 }, win, null)?.shown).toEqual({ x: 1000, y: 40, width: 200, height: 300 })
    expect(snapshotFrame({ ...pane, width: 0 }, win, null)).toBeNull()
    expect(snapshotFrame({ ...pane, x: 1300 }, win, null)).toBeNull()
    expect(snapshotFrame({ ...pane, y: NaN }, win, null)).toBeNull()
  })
})

describe('fnv1a32', () => {
  it('matches the reference values pane_control.rs tests', () => {
    expect(fnv1a32('')).toBe('811c9dc5')
    expect(fnv1a32('a')).toBe('e40c292c')
    expect(fnv1a32('foobar')).toBe('bf9cf968')
    expect(fnv1a32('é\n')).not.toBe(fnv1a32('e\n'))
  })

  it('is what the pane reports as loaded, and a binary file has no lines', () => {
    const l = loadedOf('a\nbé', 5, false, false)
    expect([l.hash, l.lines, l.lengths]).toEqual([fnv1a32('a\nbé'), ['a', 'bé'], [1, 2]])
    expect(loadedOf('', 9, false, true)).toMatchObject({ lines: [], lengths: [], hash: fnv1a32('') })
  })
})

describe('highlights', () => {
  it('adds, replaces by id in place and clears by id or all', () => {
    let m = loadedPane()
    for (const op of [hl('a', 1), hl('b', 2), hl('c', 3)]) m = applyOp(m, op, null).model
    const r = applyOp(m, hl('b', 7, { colour: 'green', note: 'here' }), null)
    expect(r.result).toEqual({ status: 'replaced', reason: null })
    expect(r.model.highlights.map((h) => [h.id, h.line, h.colour])).toEqual([['a', 1, 'yellow'], ['b', 7, 'green'], ['c', 3, 'yellow']])
    expect(r.model.highlights).toHaveLength(3)
    const one = applyOp(r.model, { op: 'clear_highlights', id: 'a' }, null)
    expect(one.result.status).toBe('cleared')
    expect(one.model.highlights.map((h) => h.id)).toEqual(['b', 'c'])
    expect(applyOp(one.model, { op: 'clear_highlights', id: 'zz' }, null).result).toEqual({ status: 'refused', reason: 'no highlight with id "zz"' })
    const all = applyOp(one.model, { op: 'clear_highlights', id: null }, null)
    expect([all.model.highlights, all.result]).toEqual([[], { status: 'cleared', reason: '2 cleared' }])
  })

  it('refuses a line past the end, clamps to_line and a span end, and refuses a span past the line', () => {
    const m = loadedPane()
    expect(applyOp(m, hl('a', 11), null).result).toEqual({ status: 'refused', reason: 'line 11 is past the end of the file (10 lines)' })
    const r = applyOp(m, hl('a', 9, { toLine: 40 }), null)
    expect([r.result.status, r.model.highlights[0].toLine]).toEqual(['clamped', 10])
    expect(r.result.reason).toContain('to_line 40 is past the end of the file; clamped to 10')
    const ten = applyOp(m, hl('b', 10, { toLine: 10 }), null)
    expect(ten.result.status).toBe('applied')
    const span = applyOp(m, hl('s', 2, { startCol: 3, endCol: 99 }), null)
    expect([span.result.status, span.model.highlights[0].endCol]).toEqual(['clamped', 6])
    expect(applyOp(m, hl('s', 2, { startCol: 7, endCol: 9 }), null).result.reason).toBe('start_col 7 is past the end of line 2 (6 characters)')
    expect(applyOp(m, hl('s', 2, { startCol: 6, endCol: 6 }), null).result.status).toBe('applied')
  })

  it('stops at exactly 100 per pane, and a replacement at the cap still works', () => {
    let m = loadedPane()
    for (let i = 0; i < PANE_CAPS.highlights; i++) {
      const r = applyOp(m, hl(`h${i}`, 1 + (i % 10)), null)
      expect(r.result.status).toBe('applied')
      m = r.model
    }
    expect(m.highlights).toHaveLength(100)
    expect(applyOp(m, hl('one-more', 1), null).result).toEqual({ status: 'refused', reason: 'the pane holds at most 100 highlights; clear one first' })
    expect(applyOp(m, hl('h5', 4), null).result.status).toBe('replaced')
  })

  it('needs the loaded file and refuses an id a drawing holds', () => {
    expect(applyOp(emptyPane(), hl('a', 1), null).result.reason).toContain('has not loaded its file yet')
    const bin = reload(emptyPane(), loadedOf('', 4, false, true))
    expect(applyOp(bin, hl('a', 1), null).result.reason).toContain('no text lines')
    const m = applyOp(loadedPane(), arrow('x', 1, 2), null).model
    expect(applyOp(m, hl('x', 1), null).result.reason).toContain('id "x" is a drawing')
    expect(applyOp(applyOp(loadedPane(), hl('y', 1), null).model, arrow('y', 1, 2), null).result.reason).toContain('id "y" is a highlight')
  })
})

describe('drawings', () => {
  it('adds, replaces by id, clears, and refuses line anchors past the end', () => {
    let m = applyOp(loadedPane(), arrow('a', 1, 3), null).model
    const r = applyOp(m, arrow('a', 2, 4), null)
    expect([r.result.status, r.model.drawings.length, r.model.drawings[0].points[0]]).toEqual(['replaced', 1, { line: 2, col: 0 }])
    m = r.model
    expect(applyOp(m, arrow('b', 1, 11), null).result.reason).toBe('points[1].line 11 is past the end of the file (10 lines)')
    expect(applyOp(emptyPane(), arrow('b', 1, 2), null).result.status).toBe('refused')
    expect(applyOp(emptyPane(), poly('p', 3), null).result.status).toBe('applied')
    expect(applyOp(m, { op: 'clear_drawings', id: 'a' }, null).model.drawings).toEqual([])
    expect(applyOp(m, { op: 'clear_drawings', id: 'q' }, null).result.reason).toBe('no drawing with id "q"')
  })

  it('stops at exactly 200 drawings and 2000 points in all, counting a replacement without its old points', () => {
    let m = emptyPane()
    for (let i = 0; i < PANE_CAPS.drawings; i++) m = applyOp(m, poly(`d${i}`, 2), null).model
    expect(m.drawings).toHaveLength(200)
    expect(applyOp(m, poly('extra', 2), null).result.reason).toBe('the pane holds at most 200 drawings; clear one first')
    expect(applyOp(m, poly('d0', 2), null).result.status).toBe('replaced')

    let p = applyOp(emptyPane(), poly('big', 1500), null).model
    expect(applyOp(p, poly('more', 501), null).result.reason).toBe('the pane holds at most 2000 points in all its drawings; 1500 are used and this one has 501')
    p = applyOp(p, poly('more', 500), null).model
    expect(paneReport('/f', p, null, 1).points).toBe(2000)
    expect(applyOp(p, poly('big', 1500), null).result.status).toBe('replaced')
    expect(applyOp(p, poly('big', 1501), null).result.status).toBe('refused')
  })
})

describe('a view without line rows', () => {
  it('keeps line-anchored shapes, and highlights outside Markdown, but says they are not drawn; pane shapes still are', () => {
    const box: PaneOp = { op: 'draw', id: 'b', shape: 'box', anchor: 'lines', points: [{ line: 1, col: 0 }, { line: 2, col: 0 }], colour: 'red', width: 2, text: null }
    for (const [view, what] of [['rendered', 'rendered Markdown'], ['other', "a view without the file's own lines"]] as const) {
      const g = geo({ view })
      for (const op of [arrow('a', 1, 2), box]) {
        const d = applyOp(loadedPane(), op, g)
        expect(d.result.status).toBe('not_shown')
        expect(d.result.reason).toContain(`kept, but the pane shows ${what}`)
        expect(d.result.reason).toContain('so it is not drawn')
        expect(d.model.drawings).toHaveLength(1)
      }
      expect(applyOp(loadedPane(), poly('p', 2), g).result).toEqual({ status: 'applied', reason: null })
    }
    const h = applyOp(loadedPane(), hl('h', 2), geo({ view: 'other' }))
    expect([h.result.status, h.model.highlights.map((x) => x.id)]).toEqual(['not_shown', ['h']])
    for (const g of [geo(), geo({ view: 'loading' }), null]) expect(applyOp(loadedPane(), hl('h', 2), g).result).toEqual({ status: 'applied', reason: null })
  })

  it('says a highlight in rendered Markdown was shown on a rendered block, keeping what else happened to it', () => {
    const g = geo({ view: 'rendered', holdsBlock: () => true })
    const first = applyOp(loadedPane(), hl('h', 2), g)
    expect(first.result.status).toBe('applied')
    expect(first.result.reason).toMatch(/^shown on a rendered block/)
    expect(applyOp(first.model, hl('h', 3), g).result).toEqual({ status: 'replaced', reason: first.result.reason })
    const clamped = applyOp(loadedPane(), hl('c', 2, { toLine: 40 }), g).result
    expect(clamped).toEqual({ status: 'clamped', reason: `to_line 40 is past the end of the file; clamped to 10; ${first.result.reason}` })
    expect(applyOp(loadedPane(), hl('x', 99), g).result).toEqual({ status: 'refused', reason: 'line 99 is past the end of the file (10 lines)' })
  })

  it('says a highlight was not drawn when no rendered block holds its lines', () => {
    const asked: number[][] = []
    const g = geo({ view: 'rendered', holdsBlock: (from, to) => (asked.push([from, to]), false) })
    const r = applyOp(loadedPane(), hl('h', 2, { toLine: 3 }), g)
    expect(asked).toEqual([[2, 3]])
    expect(r.result.status).toBe('not_shown')
    expect(r.result.reason).toContain('no rendered block holds these lines')
    expect(r.model.highlights).toHaveLength(1)
  })

  it('before the pane is measured, decides by the file type: Markdown and CSV have no line rows, JSON waits', () => {
    expect(['markdown', 'csv', 'json', 'text', 'other'].map(expectedView)).toEqual(['rendered', 'other', null, null, null])
    for (const g of [null, geo({ view: 'loading' })]) {
      const h = applyOp(loadedPane(), hl('h', 2), g, 'rendered').result
      expect(h.status).toBe('applied')
      expect(h.reason).toMatch(/^to be shown on a rendered block/)
      expect(applyOp(loadedPane(), arrow('a', 1, 2), g, 'rendered').result.status).toBe('not_shown')
      expect(applyOp(loadedPane(), arrow('a', 1, 2), g, 'other').result.status).toBe('not_shown')
      expect(applyOps(loadedPane(), [hl('h', 2)], g, true, 'other').results[0].status).toBe('not_shown')
    }
    expect(applyOp(loadedPane(), hl('h', 2), geo(), 'rendered').result.status).toBe('applied')
  })
})

describe('scroll', () => {
  const m = loadedPane()
  it('puts a line at the top, and clamps past the end of the file or of the scroll range', () => {
    expect(applyOp(m, scroll({ to: 'line', line: 1 }), geo()).top).toBe(0)
    const three = applyOp(m, scroll({ to: 'line', line: 3 }), geo())
    expect([three.top, three.result]).toEqual([8 + 2 * 18, { status: 'applied', reason: null }])
    const far = applyOp(m, scroll({ to: 'line', line: 9 }), geo())
    expect(far.top).toBe(196 - 90)
    expect(far.result).toEqual({ status: 'clamped', reason: 'the end of the file stops line 9 from reaching the top of the pane' })
    const past = applyOp(m, scroll({ to: 'line', line: 5000 }), geo({ clientHeight: 18, scrollHeight: 196 }))
    expect(past.result.status).toBe('clamped')
    expect(past.result.reason).toContain('line 5000 is past the end of the file (10 lines); scrolled to line 10')
    expect(past.top).toBe(8 + 9 * 18)
  })

  it('scrolls to a fraction, the top and the bottom', () => {
    expect(applyOp(m, scroll({ to: 'fraction', fraction: 0.5 }), geo()).top).toBe(53)
    expect(applyOp(m, scroll({ to: 'top' }), geo({ scrollTop: 50 })).top).toBe(0)
    expect(applyOp(m, scroll({ to: 'bottom' }), geo()).top).toBe(106)
  })

  it('estimates a line outside the source view and says so; refuses when the pane is not on screen', () => {
    const r = applyOp(m, scroll({ to: 'line', line: 10 }), geo({ view: 'rendered', scrollHeight: 1090 }))
    expect([r.top, r.result.status]).toEqual([1000, 'applied'])
    expect(r.result.reason).toContain('rendered Markdown')
    expect(applyOp(m, scroll({ to: 'top' }), null).result).toEqual({ status: 'refused', reason: 'the pane is not on screen' })
    expect(applyOp(m, scroll({ to: 'top' }), geo({ clientHeight: 0 })).result.status).toBe('refused')
  })

  it('reports the visible lines for a scroll position', () => {
    expect(visibleLines(10, geo(), 0)).toEqual({ fromLine: 1, toLine: 5, approximate: false })
    expect(visibleLines(10, geo(), 8 + 2 * 18)).toEqual({ fromLine: 3, toLine: 7, approximate: false })
    expect(visibleLines(10, geo(), 106)).toEqual({ fromLine: 6, toLine: 10, approximate: false })
    expect(visibleLines(100, geo({ view: 'rendered', scrollHeight: 1000, clientHeight: 100 }), 500)).toEqual({ fromLine: 51, toLine: 60, approximate: true })
    expect(visibleLines(null, geo(), 0)).toBeNull()
  })
})

describe('applyOps', () => {
  const ops: PaneOp[] = [scroll({ to: 'line', line: 3 }, true), hl('a', 2), hl('b', 99), hl('c', 4), scroll({ to: 'bottom' })]
  it('applies in order, and with stop-on-error skips everything after the first refusal', () => {
    const r = applyOps(loadedPane(), ops, geo(), true)
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'refused', 'skipped', 'skipped'])
    expect(r.model.highlights.map((h) => h.id)).toEqual(['a'])
    expect(r.scroll).toEqual({ top: 44, smooth: true })
  })

  it('without stop-on-error applies the rest, and the last scroll decides where the pane lands', () => {
    const r = applyOps(loadedPane(), ops, geo(), false)
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'refused', 'applied', 'applied'])
    expect(r.model.highlights.map((h) => h.id)).toEqual(['a', 'c'])
    expect(r.scroll).toEqual({ top: 106, smooth: false })
  })

  it('applies a later operation to the model an earlier one made', () => {
    const r = applyOps(loadedPane(), [hl('a', 1), hl('a', 5), { op: 'clear_highlights', id: 'a' }, hl('a', 6)], null, true)
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'replaced', 'cleared', 'applied'])
    expect(r.model.highlights.map((h) => h.line)).toEqual([6])
  })

  it('never changes the model it was given', () => {
    const m = loadedPane()
    const before = JSON.stringify(m)
    applyOps(m, [hl('a', 1), arrow('b', 1, 2), { op: 'clear_highlights', id: null }], geo(), false)
    expect(JSON.stringify(m)).toBe(before)
  })
})

describe('reload', () => {
  it('drops highlights and drawings whose lines are gone, with a notice each, and keeps the rest', () => {
    let m = loadedPane()
    for (const op of [hl('keep', 2), hl('gone', 3, { toLine: 9 }), arrow('arrow-keep', 1, 4), arrow('arrow-gone', 1, 8), poly('pane', 3)]) m = applyOp(m, op, null).model
    const shorter = 'a\nb\nc\nd\ne'
    const r = reload(m, loadedOf(shorter, shorter.length, false, false))
    expect(r.highlights.map((h) => h.id)).toEqual(['keep'])
    expect(r.drawings.map((d) => d.id)).toEqual(['arrow-keep', 'pane'])
    expect(texts(r)).toEqual([
      'highlight "gone" dropped: line 9 is gone after the file reloaded (5 lines)',
      'drawing "arrow-gone" dropped: line 8 is gone after the file reloaded (5 lines)',
    ])
    expect(r.highlights[0].line).toBe(2)
    expect(r.loaded?.hash).toBe(fnv1a32(shorter))
  })

  it('cuts a span highlight to a shorter line, and drops one whose line got shorter than its start', () => {
    let m = loadedPane()
    // Line 2 is "line 2" (6 characters).
    for (const op of [hl('fits', 2, { startCol: 1, endCol: 3 }), hl('cut', 2, { startCol: 2, endCol: 6 }), hl('gone', 2, { startCol: 5, endCol: 6 }), hl('edge', 2, { startCol: 4, endCol: 6 })])
      m = applyOp(m, op, null).model
    const text = 'line 1\nlin\nx'
    const r = reload(m, loadedOf(text, text.length, false, false))
    expect(r.highlights.map((h) => [h.id, h.startCol, h.endCol])).toEqual([['fits', 1, 3], ['cut', 2, 3]])
    expect(texts(r)).toEqual([
      'highlight "cut" cut to end_col 3: line 2 is shorter after the file reloaded',
      'highlight "gone" dropped: line 2 has 3 characters after the file reloaded, fewer than start_col 5',
      'highlight "edge" dropped: line 2 has 3 characters after the file reloaded, fewer than start_col 4',
    ])
    const exact = 'line 1\nline\nx'
    expect(reload(m, loadedOf(exact, exact.length, false, false)).highlights.find((h) => h.id === 'edge')).toMatchObject({ startCol: 4, endCol: 4 })
  })

  it('keeps everything when the same text loads again, and keeps at most 10 notices', () => {
    const m = applyOp(loadedPane(), hl('a', 10), null).model
    expect(reload(m, loadedOf(TEN, TEN.length, false, false)).highlights).toHaveLength(1)
    let many = loadedPane()
    for (let i = 0; i < 15; i++) many = { ...many, notices: [...many.notices, { text: `n${i}`, gen: 0 }] }
    many = applyOp(many, hl('x', 10), null).model
    const r = reload(many, loadedOf('one', 3, false, false))
    expect(r.notices).toHaveLength(10)
    expect(r.notices[r.notices.length - 1].text).toContain('highlight "x" dropped')
  })
})

describe('owner scroll and the report', () => {
  it('flags an owner scroll once with a notice, and clears both once told', () => {
    const m = ownerScroll(ownerScroll(loadedPane()))
    expect([m.ownerScrolled, m.notices.length]).toEqual([true, 1])
    expect(told(m, 0, m.gen)).toMatchObject({ ownerScrolled: false, notices: [] })
    expect(told(m, m.gen, m.gen)).toBe(m)
  })

  it('clears only the generations a result carried: an earlier or a later notice stays, even with the same text', () => {
    const shorter = (m: PaneModel) => reload(m, loadedOf('a', 1, false, false))
    const one = shorter(applyOp(loadedPane(), hl('x', 5), null).model)
    // Highlight "x" on line 5 is dropped by the first reload: two notices with the same text and different generations.
    const again = shorter(applyOp(reload(one, loadedOf(TEN, TEN.length, false, false)), hl('x', 5), null).model)
    expect(texts(again)).toEqual([texts(one)[0], texts(one)[0]])
    const [g1, g2] = again.notices.map((n) => n.gen)
    expect(g2).toBeGreaterThan(g1)
    expect(texts(told(again, 0, g1))).toEqual([texts(one)[0]])
    expect(told(again, 0, g1).notices[0].gen).toBe(g2)
    expect(texts(told(again, g1, g2))).toEqual([texts(one)[0]])
    expect(told(again, g1, g2).notices[0].gen).toBe(g1)
    const scrolled = ownerScroll(again)
    expect(told(scrolled, 0, g2)).toMatchObject({ ownerScrolled: true })
    expect(told(scrolled, 0, scrolled.scrolledGen).ownerScrolled).toBe(false)
    expect(paneReport('/p', scrolled, null, 1, 0, g2)).toMatchObject({ ownerScrolled: true, notices: [OWNER_SCROLL_NOTICE] })
    expect(paneReport('/p', scrolled, null, 1, 0, scrolled.scrolledGen)).toMatchObject({ ownerScrolled: false, notices: [] })
  })

  it('stamps an owner scroll again once a result carried the last one, and not before', () => {
    const m = ownerScroll(loadedPane())
    expect(ownerScroll(m, 0)).toBe(m)
    const after = ownerScroll(m, m.scrolledGen)
    expect(after.scrolledGen).toBeGreaterThan(m.scrolledGen)
    expect(texts(after)).toEqual([OWNER_SCROLL_NOTICE])
  })

  it('reports what the backend stores, without line text or coordinates', () => {
    let m = loadedPane()
    for (const op of [hl('h', 2, { startCol: 1, endCol: 3, note: 'secret note' }), arrow('a', 3, 5), poly('p', 4)]) m = applyOp(m, op, null).model
    const r = paneReport('/r/a.txt', m, geo(), 7, 44)
    expect(r).toMatchObject({
      path: '/r/a.txt', seq: 7, view: 'source', totalLines: 10, visible: { fromLine: 3, toLine: 7, approximate: false },
      loaded: { size: TEN.length, hash: fnv1a32(TEN), truncated: false }, points: 6, caps: PANE_CAPS, ownerScrolled: false,
    })
    expect(r.scrollFraction).toBeCloseTo(44 / 106)
    expect(r.highlights).toEqual([{ id: 'h', line: 2, toLine: 2, startCol: 1, endCol: 3, colour: 'yellow' }])
    expect(r.drawings).toEqual([
      { id: 'a', shape: 'arrow', anchor: 'lines', colour: 'red', line: 3, toLine: 5, points: 2 },
      { id: 'p', shape: 'polyline', anchor: 'pane', colour: 'blue', line: null, toLine: null, points: 4 },
    ])
    expect(JSON.stringify(r)).not.toContain('line 2')
    expect(paneReport('/x', emptyPane(), null, 1)).toMatchObject({ view: 'loading', totalLines: null, visible: null })
  })
})

describe('ownerScrolledBy', () => {
  const still: ScrollWatch = { height: 1000, fontSize: 13, ai: null }
  const asked = (from: number, to: number, smooth: boolean): ScrollWatch => ({ ...still, ai: { from, to, until: 100 + AI_SCROLL_WINDOW_MS[smooth ? 'smooth' : 'instant'] } })
  const seen = (top: number, now: number, more: Partial<{ height: number; fontSize: number }> = {}) => ({ top, now, height: 1000, fontSize: 13, ...more })

  it.each([
    ['a scroll nobody asked for', still, seen(50, 100), true],
    ["the AI's instant scroll landing", asked(0, 300, false), seen(300, 150), false],
    ["the AI's instant scroll landing late, in a throttled window", asked(0, 300, false), seen(300.5, 100 + AI_SCROLL_WINDOW_MS.instant), false],
    ["a scroll at the AI's landing place after its window", asked(0, 300, false), seen(300, 101 + AI_SCROLL_WINDOW_MS.instant), true],
    ["the AI's smooth scroll on its way", asked(400, 100, true), seen(250, 1500), false],
    ["the AI's smooth scroll on its way, late", asked(400, 100, true), seen(250, 100 + AI_SCROLL_WINDOW_MS.smooth), false],
    ['a smooth scroll still on its way after its window', asked(400, 100, true), seen(250, 101 + AI_SCROLL_WINDOW_MS.smooth), true],
    ["a scroll outside the AI's path while it runs", asked(0, 300, true), seen(301.5, 200), true],
    ['a scroll back past where the AI started', asked(100, 300, true), seen(98, 200), true],
    ['the position clamped as the file got shorter', still, seen(20, 100, { height: 600 }), false],
    ['a font size change keeping the reading position', still, seen(80, 100, { fontSize: 15 }), false],
    ['a content height change of a pixel or less', still, seen(80, 100, { height: 1001 }), true],
  ] as const)('%s', (_, w, s, owner) => {
    expect(ownerScrolledBy(w, s).owner).toBe(owner)
  })

  it('ends the AI scroll when it lands, keeps it while it runs or the layout moves, and remembers the size', () => {
    const w = asked(0, 300, true)
    expect(ownerScrolledBy(w, seen(150, 200)).next).toEqual(w)
    expect(ownerScrolledBy(w, seen(299.5, 200)).next.ai).toBeNull()
    expect(ownerScrolledBy(w, seen(10, 200, { height: 800, fontSize: 15 })).next).toEqual({ height: 800, fontSize: 15, ai: w.ai })
    expect(ownerScrolledBy(w, seen(500, 200)).next.ai).toBeNull()
    const landed = ownerScrolledBy(w, seen(300, 200)).next
    expect(ownerScrolledBy(landed, seen(300, 210)).owner).toBe(true)
  })
})
