import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FONT_MAX, FONT_MIN, type Geom } from './zoom'

const KEY = 'margin.settings.v1'
let data: Record<string, string>
let writes = 0
vi.stubGlobal('localStorage', {
  getItem: (k: string) => data[k] ?? null,
  setItem: (k: string, v: string) => {
    writes++
    data[k] = v
  },
})

type Store = typeof import('./previewZoom')
let z: Store
/** What is on disk once the pending save has run. */
const saved = () => {
  vi.runAllTimers()
  return JSON.parse(data[KEY]).preview
}
/** Quits (the pending save runs) and starts again from what is on disk. */
async function restart() {
  vi.runAllTimers()
  vi.resetModules()
  z = await import('./previewZoom')
}

/** A 400x300 image in a 232x182 box: with 16 px of margin on each side, Fit is 50%. */
const G: Geom = { nw: 400, nh: 300, bw: 232, bh: 182 }

async function launch(stored?: unknown) {
  data = stored === undefined ? {} : { [KEY]: typeof stored === 'string' ? stored : JSON.stringify(stored) }
  writes = 0
  vi.resetModules()
  z = await import('./previewZoom')
}

beforeEach(() => {
  vi.useFakeTimers()
  return launch()
})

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
    await restart()
    expect(z.getFontSize()).toBe(19)
    await launch('{"preview": {"fontSize": "huge"}}')
    expect(z.getFontSize()).toBe(12)
    await launch('not json')
    expect(z.getFontSize()).toBe(12)
  })
})

describe('saving', () => {
  it('writes nothing when a change changes nothing', () => {
    z.setFontSize(12)
    z.resetFontSize()
    z.setGeom('/a.png', 'image', G)
    z.setMediaZoom('/a.png', 'image', 'fit')
    vi.runAllTimers()
    expect(writes).toBe(0)
  })

  it('the settings store itself does not save a preview patch that changes nothing', async () => {
    const store = await import('./settingsStore')
    store.setPreview({ fontSize: 12, mediaZoom: { image: 'fit', video: 'fit' } })
    vi.runAllTimers()
    expect(writes).toBe(0)
    store.setPreview({ fontSize: 13 })
    vi.runAllTimers()
    expect(writes).toBe(1)
  })

  it('writes once for a stream of changes, 250 ms after the last', () => {
    for (let i = 0; i < 10; i++) {
      z.stepFontSize(1)
      vi.advanceTimersByTime(100)
    }
    expect(z.getFontSize()).toBe(22)
    expect(writes).toBe(0)
    vi.advanceTimersByTime(149)
    expect(writes).toBe(0)
    vi.advanceTimersByTime(1)
    expect(writes).toBe(1)
    expect(saved().fontSize).toBe(22)
  })

  it('tells listeners before the size changes, while the old size still shows, and not for no change', () => {
    const seen: [number, number, number][] = []
    const off = z.onBeforeFontChange((from, to) => seen.push([from, to, z.getFontSize()]))
    z.setFontSize(16)
    z.setFontSize(16)
    z.setFontSize(99)
    off()
    z.setFontSize(10)
    expect(seen).toEqual([[12, 16, 12], [16, 40, 16]])
  })
})

describe('which zooms are kept', () => {
  it('every open tab and the shown file, also one with no tab', () => {
    expect(z.mediaZoomKeep(['/r/a.png'], '/outside/b.png')).toEqual(['/r/a.png', '/outside/b.png'])
    expect(z.mediaZoomKeep(['/r/a.png'], null)).toEqual(['/r/a.png'])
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
    expect(z.shownScale(z.mediaZoom('/a.png', 'image'))).toBeCloseTo(0.625)
    z.stepMediaZoom('/a.png', 'image', -1)
    z.stepMediaZoom('/a.png', 'image', -1)
    expect(z.shownScale(z.mediaZoom('/a.png', 'image'))).toBeCloseTo(0.4)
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
    await restart()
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
