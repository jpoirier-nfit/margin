import { describe, expect, it } from 'vitest'
import {
  canPan, centred, clampFont, clampZoom, dragPan, dragStartsPan, fitScale, FONT_DEFAULT, FONT_MAX, FONT_MIN, hasPixels,
  keptScrollTop, layout, panBy, parseSavedZoom, percent, placed, stepFont, stepZoom, wheelAction, wheelFactor,
  wheelFontSteps, wheelPixels, ZOOM_MAX, ZOOM_MIN, zoomAt, zoomKey, zoomTargetOf, type Geom, type KeyLike, type WheelLike,
} from './zoom'

const wheel = (p: Partial<WheelLike>): WheelLike => ({
  deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...p,
})
const key = (p: Partial<KeyLike>): KeyLike => ({
  key: '', code: '', metaKey: true, ctrlKey: false, altKey: false, repeat: false, ...p,
})
/** A 400x300 image in a 232x182 box: 16 px of margin per side leaves 200x150 of room, so Fit is 50%. */
const G: Geom = { nw: 400, nh: 300, bw: 232, bh: 182 }

describe('what zooms how', () => {
  it.each([
    ['image', 'image'], ['video', 'video'], ['audio', null], ['pdf', null],
    ['markdown', 'text'], ['csv', 'text'], ['json', 'text'], ['text', 'text'], ['other', 'text'],
  ] as const)('%s is %s', (kind, target) => expect(zoomTargetOf(kind)).toBe(target))
})

describe('clamping', () => {
  it.each([
    [14, 14], [7, FONT_MIN], [41, FONT_MAX], [8, 8], [40, 40], [13.6, 14], [-5, FONT_MIN],
    [NaN, FONT_DEFAULT], [Infinity, FONT_DEFAULT], [-Infinity, FONT_DEFAULT], ['16', FONT_DEFAULT], [null, FONT_DEFAULT], [undefined, FONT_DEFAULT],
  ])('font %s is %s', (v, out) => expect(clampFont(v)).toBe(out))

  it.each([
    [1, 1], [2.5, 2.5], [0.001, ZOOM_MIN], [1000, ZOOM_MAX], [0, 1], [-2, 1], [NaN, 1], [Infinity, 1], ['2', 1],
  ])('zoom %s is %s', (v, out) => expect(clampZoom(v)).toBe(out))

  it.each([
    ['fit', 'fit'], [2, 2], [1e9, ZOOM_MAX], [1e-9, ZOOM_MIN], [0, 'fit'], [NaN, 'fit'], [Infinity, 'fit'], ['3', 'fit'], [null, 'fit'], [{}, 'fit'],
  ])('a saved zoom %s is %s', (v, out) => expect(parseSavedZoom(v)).toBe(out))
})

describe('steps', () => {
  it('font steps by one pixel and stops at the limits', () => {
    expect(stepFont(12, 1)).toBe(13)
    expect(stepFont(12, -1)).toBe(11)
    expect(stepFont(FONT_MAX, 1)).toBe(FONT_MAX)
    expect(stepFont(FONT_MIN, -1)).toBe(FONT_MIN)
    expect(stepFont(NaN, 1)).toBe(FONT_DEFAULT + 1)
  })

  it('zoom steps by a factor and stops at the limits', () => {
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(1, -1)).toBe(0.8)
    expect(stepZoom(2, 1)).toBe(2.5)
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX)
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN)
  })
})

describe('wheel', () => {
  it('converts lines and pages to pixels and drops garbage', () => {
    expect(wheelPixels(wheel({ deltaY: 3, deltaMode: 1 }), 500)).toEqual({ x: 0, y: 48 })
    expect(wheelPixels(wheel({ deltaY: 1, deltaMode: 2 }), 500)).toEqual({ x: 0, y: 500 })
    expect(wheelPixels(wheel({ deltaX: 7, deltaY: -4 }), 500)).toEqual({ x: 7, y: -4 })
    expect(wheelPixels(wheel({ deltaX: NaN, deltaY: Infinity }), 500)).toEqual({ x: 0, y: 0 })
  })

  it('wheel up zooms in, down zooms out, and one event of any size stays bounded', () => {
    expect(wheelFactor(-10, false)).toBeGreaterThan(1)
    expect(wheelFactor(10, false)).toBeLessThan(1)
    expect(wheelFactor(0, false)).toBe(1)
    expect(wheelFactor(1e9, false)).toBe(wheelFactor(120, false))
    expect(wheelFactor(-1e9, true)).toBe(wheelFactor(-120, true))
    expect(wheelFactor(-1e9, true)).toBeLessThan(4)
    expect(wheelFactor(1e9, true)).toBeGreaterThan(0.25)
    expect(wheelFactor(-5, true)).toBeGreaterThan(wheelFactor(-5, false))
  })

  it('font steps come once per wheel distance, one per event at most, and restart when the direction turns', () => {
    let acc = 0
    const run = (dy: number) => {
      const r = wheelFontSteps(acc, dy)
      acc = r.acc
      return r.steps
    }
    expect([run(-5), run(-5), run(-5), run(-5)]).toEqual([0, 0, 0, 1])
    expect(run(-1e9)).toBe(1)
    expect(acc).toBe(0)
    expect([run(-15), run(10), run(10)]).toEqual([0, 0, -1])
    expect(run(NaN)).toBe(0)
  })

  it.each([
    ['text', {}, null],
    ['text', { shiftKey: true }, null],
    ['text', { metaKey: true }, { kind: 'font', dy: -10 }],
    ['text', { ctrlKey: true }, { kind: 'font', dy: -10 }],
    ['image', { shiftKey: true }, { kind: 'pan', dx: 0, dy: -10 }],
    ['video', { shiftKey: true }, { kind: 'pan', dx: 0, dy: -10 }],
  ] as const)('%s with %j does %j', (target, mods, out) => {
    expect(wheelAction(target, wheel({ deltaY: -10, ...mods }), 500)).toEqual(out)
  })

  it('a plain wheel or a pinch zooms images and video', () => {
    for (const target of ['image', 'video'] as const) {
      expect(wheelAction(target, wheel({ deltaY: -10 }), 500)).toEqual({ kind: 'zoom', factor: wheelFactor(-10, false) })
      expect(wheelAction(target, wheel({ deltaY: -10, ctrlKey: true }), 500)).toEqual({ kind: 'zoom', factor: wheelFactor(-10, true) })
      expect(wheelAction(target, wheel({ deltaY: -10, metaKey: true }), 500)).toEqual({ kind: 'zoom', factor: wheelFactor(-10, true) })
      expect(wheelAction(target, wheel({ deltaY: -10, metaKey: true, shiftKey: true }), 500)).toEqual({ kind: 'zoom', factor: wheelFactor(-10, true) })
      expect(wheelAction(target, wheel({ deltaY: -10, ctrlKey: true, shiftKey: true }), 500)).toEqual({ kind: 'zoom', factor: wheelFactor(-10, true) })
      expect(wheelAction(target, wheel({ deltaX: 5 }), 500)).toBeNull()
    }
  })
})

describe('keys', () => {
  it.each([
    [{ key: '=', code: 'Equal' }, 'in'],
    [{ key: '+', code: 'Equal', shiftKey: true }, 'in'],
    [{ key: '+', code: 'BracketRight' }, 'in'],
    [{ key: '+', code: 'NumpadAdd' }, 'in'],
    [{ key: '-', code: 'Minus' }, 'out'],
    [{ key: '-', code: 'Slash' }, 'out'],
    [{ key: '0', code: 'Digit0' }, 'reset'],
    [{ key: 'à', code: 'Digit0' }, 'reset'],
    [{ key: 'ß', code: 'Minus' }, 'out'],
    [{ key: ']', code: 'Equal' }, null],
    [{ key: '1', code: 'Digit1' }, null],
    [{ key: 'w', code: 'KeyW' }, null],
    [{ key: '=', code: 'Equal', metaKey: false }, null],
    [{ key: '=', code: 'Equal', ctrlKey: true }, null],
    [{ key: '=', code: 'Equal', altKey: true }, null],
    [{ key: '=', code: 'Equal', repeat: true }, null],
    [{ key: '=', code: 'Equal', isComposing: true }, null],
    [{ key: 'Process', code: 'Equal', keyCode: 229 }, null],
  ])('%j is %s', (p, out) => expect(zoomKey(key(p))).toBe(out))
})

describe('media layout', () => {
  it('fits inside the box with a margin and never above 100%', () => {
    expect(fitScale(G)).toBe(0.5)
    expect(fitScale({ nw: 100, nh: 100, bw: 100, bh: 100 })).toBe(0.68)
    expect(fitScale({ ...G, bw: 5000, bh: 5000 })).toBe(1)
    expect(fitScale({ nw: 0, nh: 0, bw: 100, bh: 100 })).toBe(1)
    expect(fitScale({ nw: NaN, nh: 10, bw: 100, bh: 100 })).toBe(1)
    expect(fitScale({ nw: 1e9, nh: 1e9, bw: 100, bh: 100 })).toBe(ZOOM_MIN)
  })

  it('centres content smaller than the box and keeps larger content covering it', () => {
    expect(layout({ zoom: 'fit', x: 999, y: 999 }, G)).toEqual({ scale: 0.5, left: 16, top: 16, width: 200, height: 150 })
    const far = layout({ zoom: 2, x: 5000, y: -5000 }, G)
    expect(far.left).toBe(0)
    expect(far.top).toBe(G.bh - 600)
    expect(layout({ zoom: 2, x: NaN, y: NaN }, G)).toMatchObject({ left: 0, top: 0 })
  })

  it('a stale position from another size is clamped back into reach', () => {
    const v = placed({ zoom: 4, x: -1e6, y: 1e6 }, G)
    expect(v.x).toBe(G.bw - 1600)
    expect(v.y).toBe(0)
    expect(placed({ zoom: 'fit', x: 5, y: 5 }, G)).toEqual({ zoom: 'fit', x: 0, y: 0 })
  })

  it('zooming keeps the point under the cursor in place', () => {
    const from = { zoom: 1, x: -100, y: -50 }
    const to = zoomAt(from, G, 2, 60, 40)
    // The image pixel under (60, 40) was (160, 90); at 2x it is at 320 + x, so x is 60 - 320.
    expect(to).toEqual({ zoom: 2, x: 60 - 320, y: 40 - 180 })
    const back = zoomAt(to, G, 1, 60, 40)
    expect(back).toEqual(from)
  })

  it('zooming from Fit starts from the fitted scale and clamps the result', () => {
    expect(zoomAt({ zoom: 'fit', x: 0, y: 0 }, G, 1, G.bw / 2, G.bh / 2)).toEqual(centred(1, G))
    expect(zoomAt({ zoom: 1, x: 0, y: 0 }, G, 1e9, 0, 0).zoom).toBe(ZOOM_MAX)
    expect(zoomAt({ zoom: 1, x: 0, y: 0 }, G, NaN, 0, 0).zoom).toBe(1)
  })

  it('centred puts the middle of the file in the middle of the box', () => {
    const v = centred(1, G)
    expect(v).toEqual({ zoom: 1, x: (G.bw - 400) / 2, y: (G.bh - 300) / 2 })
    expect(centred('fit', G)).toEqual({ zoom: 'fit', x: 0, y: 0 })
  })

  it('panning moves against the scroll and stops at the edges', () => {
    const v = centred(1, G)
    expect(panBy(v, G, 10, 20)).toEqual({ zoom: 1, x: v.x - 10, y: v.y - 20 })
    expect(panBy(v, G, -1e9, 1e9)).toEqual({ zoom: 1, x: 0, y: G.bh - 300 })
    expect(panBy(v, G, NaN, NaN)).toEqual(v)
    expect(panBy({ zoom: 'fit', x: 0, y: 0 }, G, 10, 10)).toEqual({ zoom: 'fit', x: 0, y: 0 })
  })

  it('a file too large to fit at the smallest zoom still pans from Fit, at the fitted scale', () => {
    const huge: Geom = { nw: 100_000, nh: 100_000, bw: 200, bh: 200 }
    const v = panBy({ zoom: 'fit', x: 0, y: 0 }, huge, 10, 20)
    expect(v.zoom).toBe(ZOOM_MIN)
    expect(v.x).toBeLessThan(0)
    expect(canPan({ zoom: 'fit', x: 0, y: 0 }, huge)).toBe(true)
  })

  it('a file without a pixel size (an SVG without width and height) has no 100%', () => {
    expect(hasPixels(G)).toBe(true)
    expect(hasPixels({ ...G, nw: 0 })).toBe(false)
    expect(hasPixels({ ...G, nh: NaN })).toBe(false)
  })

  it('only content larger than the box can be dragged', () => {
    expect(canPan({ zoom: 'fit', x: 0, y: 0 }, G)).toBe(false)
    expect(canPan({ zoom: 1, x: 0, y: 0 }, G)).toBe(true)
    expect(canPan({ zoom: 0.25, x: 0, y: 0 }, G)).toBe(false)
  })

  it('shows the scale as a whole percentage', () => {
    expect(percent(0.5)).toBe('50%')
    expect(percent(1.2345)).toBe('123%')
    expect(percent(0.506)).toBe('51%')
    expect(percent(0.994)).toBe('99%')
  })
})

describe('dragging', () => {
  it('the content follows the pointer', () => {
    expect(dragPan({ x: 10, y: 10 }, { x: 25, y: 4 })).toEqual({ dx: -15, dy: 6 })
    const v = centred(2, G)
    const moved = panBy(v, G, -15, 6)
    expect(moved.x - v.x).toBe(15)
    expect(moved.y - v.y).toBe(-6)
  })

  it('starts anywhere on an image, and on a video only above the 48 px controls strip', () => {
    expect(dragStartsPan('image', 999, 100)).toBe(true)
    expect(dragStartsPan('video', 51, 100)).toBe(true)
    expect(dragStartsPan('video', 52, 100)).toBe(false)
    expect(dragStartsPan('video', 90, 100)).toBe(false)
    expect(dragStartsPan('video', 300, Infinity)).toBe(true)
  })
})

describe('keeping the reading position', () => {
  it('scales the position by how much the content grew', () => {
    expect(keptScrollTop({ top: 300, height: 1000 }, 2000)).toBe(600)
    expect(keptScrollTop({ top: 300, height: 1000 }, 500)).toBe(150)
    expect(keptScrollTop({ top: 0, height: 1000 }, 2000)).toBe(0)
  })

  it('keeps the position when a height is unusable', () => {
    expect(keptScrollTop({ top: 300, height: 0 }, 2000)).toBe(300)
    expect(keptScrollTop({ top: 300, height: NaN }, 2000)).toBe(300)
    expect(keptScrollTop({ top: 300, height: 1000 }, 0)).toBe(300)
  })
})
