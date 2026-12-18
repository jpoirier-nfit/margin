import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FIT_MARGIN, FONT_MAX, FONT_MIN, ZOOM_STEP, type Geom } from './zoom'

const KEY = 'margin.settings.v1'
let data: Record<string, string>
vi.stubGlobal('localStorage', {
  getItem: (k: string) => data[k] ?? null,
  setItem: (k: string, v: string) => {
    data[k] = v
  },
})

type Store = typeof import('./previewZoom')
let z: Store
const saved = () => JSON.parse(data[KEY]).preview

/** A 400x300 image in a box where Fit is 50%. */
const G: Geom = { nw: 400, nh: 300, bw: 200 + 2 * FIT_MARGIN, bh: 150 + 2 * FIT_MARGIN }

async function launch(stored?: unknown) {
  data = stored === undefined ? {} : { [KEY]: typeof stored === 'string' ? stored : JSON.stringify(stored) }
  vi.resetModules()
  z = await import('./previewZoom')
}

beforeEach(() => launch())

describe('text font size', () => {
  it('is one size for every text preview, stepped, clamped and saved', async () => {
    expect(z.getFontSize()).toBe(12)
    z.stepFontSize(1)
    z.stepFontSize(1)
    expect(z.getFontSize()).toBe(14)
    expect(saved().fontSize).toBe(14)
    z.setFontSize(999)
    expect(z.getFontSize()).toBe(FONT_MAX)
    z.setFontSize(-3)
    expect(z.getFontSize()).toBe(FONT_MIN)
    z.setFontSize(NaN)
    expect(z.getFontSize()).toBe(12)
    z.setFontSize(20)
    z.resetFontSize()
    expect(z.getFontSize()).toBe(12)
  })

  it('survives a restart, and garbage on disk starts at the default', async () => {
    z.setFontSize(19)
    vi.resetModules()
    z = await import('./previewZoom')
    expect(z.getFontSize()).toBe(19)
    await launch('{"preview": {"fontSize": "huge"}}')
    expect(z.getFontSize()).toBe(12)
    await launch('not json')
    expect(z.getFontSize()).toBe(12)
  })
})

describe('media zoom', () => {
  it('a file starts at Fit, centred, once its size is known', () => {
    expect(z.mediaZoom('/a.png', 'image').view.zoom).toBe('fit')
    expect(z.shownScale(z.mediaZoom('/a.png', 'image'))).toBeNull()
    z.setGeom('/a.png', 'image', G)
    expect(z.shownScale(z.mediaZoom('/a.png', 'image'))).toBe(0.5)
  })

  it('zoom actions wait for the file to load, except picking Fit or a zoom', () => {
    z.stepMediaZoom('/a.png', 'image', 1)
    z.zoomMediaBy('/a.png', 'image', 2)
    z.panMedia('/a.png', 'image', 10, 10)
    expect(z.mediaZoom('/a.png', 'image').view).toEqual({ zoom: 'fit', x: 0, y: 0 })
    z.setMediaZoom('/a.png', 'image', 1)
    z.setGeom('/a.png', 'image', G)
    expect(z.mediaZoom('/a.png', 'image').view).toEqual({ zoom: 1, x: (G.bw - 400) / 2, y: (G.bh - 300) / 2 })
  })

  it('steps from the shown scale, both ways', () => {
    z.setGeom('/a.png', 'image', G)
    z.stepMediaZoom('/a.png', 'image', 1)
    expect(z.shownScale(z.mediaZoom('/a.png', 'image'))).toBeCloseTo(0.5 * ZOOM_STEP)
    z.stepMediaZoom('/a.png', 'image', -1)
    z.stepMediaZoom('/a.png', 'image', -1)
    expect(z.shownScale(z.mediaZoom('/a.png', 'image'))).toBeCloseTo(0.5 / ZOOM_STEP)
  })

  it('ignores a garbage factor', () => {
    z.setGeom('/a.png', 'image', G)
    for (const f of [NaN, Infinity, 0, -2]) z.zoomMediaBy('/a.png', 'image', f)
    expect(z.mediaZoom('/a.png', 'image').view.zoom).toBe('fit')
  })

  it('saves each change as the zoom of that type only', () => {
    z.setGeom('/a.png', 'image', G)
    z.zoomMediaBy('/a.png', 'image', 4)
    expect(saved().mediaZoom).toEqual({ image: 2, video: 'fit' })
    z.setGeom('/b.mp4', 'video', G)
    z.setMediaZoom('/b.mp4', 'video', 1)
    expect(saved().mediaZoom).toEqual({ image: 2, video: 1 })
    z.setMediaZoom('/a.png', 'image', 'fit')
    expect(saved().mediaZoom).toEqual({ image: 'fit', video: 1 })
  })

  it('a file shown for the first time starts at its own type’s saved zoom, also after a restart', async () => {
    z.setGeom('/a.png', 'image', G)
    z.setMediaZoom('/a.png', 'image', 2)
    expect(z.mediaZoom('/c.png', 'image').view.zoom).toBe(2)
    expect(z.mediaZoom('/c.mp4', 'video').view.zoom).toBe('fit')
    vi.resetModules()
    z = await import('./previewZoom')
    expect(z.mediaZoom('/d.png', 'image').view.zoom).toBe(2)
    expect(z.mediaZoom('/d.mp4', 'video').view.zoom).toBe('fit')
  })

  it('each open file keeps its own zoom; a closed one starts again from the saved zoom', () => {
    z.setGeom('/a.png', 'image', G)
    z.setGeom('/b.png', 'image', G)
    z.setMediaZoom('/a.png', 'image', 2)
    z.setMediaZoom('/b.png', 'image', 0.25)
    expect(z.mediaZoom('/a.png', 'image').view.zoom).toBe(2)
    z.keepMediaZoom(['/b.png'])
    expect(z.mediaZoom('/a.png', 'image').view.zoom).toBe(0.25)
    expect(z.mediaZoom('/b.png', 'image').view.zoom).toBe(0.25)
  })

  it('pans a zoomed file within reach, and a resize clamps the position', () => {
    z.setGeom('/a.png', 'image', G)
    z.setMediaZoom('/a.png', 'image', 2)
    z.panMedia('/a.png', 'image', 1e6, -1e6)
    expect(z.mediaZoom('/a.png', 'image').view).toEqual({ zoom: 2, x: G.bw - 800, y: 0 })
    z.setGeom('/a.png', 'image', { ...G, bw: 1000 })
    expect(z.mediaZoom('/a.png', 'image').view).toEqual({ zoom: 2, x: 100, y: 0 })
  })

  it('wheel zoom keeps the point under the cursor', () => {
    z.setGeom('/a.png', 'image', G)
    z.setMediaZoom('/a.png', 'image', 1)
    const before = z.mediaZoom('/a.png', 'image').view
    z.zoomMediaBy('/a.png', 'image', 2, { x: 50, y: 60 })
    const after = z.mediaZoom('/a.png', 'image').view
    expect((50 - after.x) / 2).toBeCloseTo(50 - before.x)
    expect((60 - after.y) / 2).toBeCloseTo(60 - before.y)
  })
})
