import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FONT_MAX, FONT_MIN, ZOOM_MAX, ZOOM_MIN, type Geom } from '../lib/zoom'

vi.mock('../lib/api', () => ({ api: { assetUrl: (p: string) => `asset://${p}` } }))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
vi.mock('../lib/previewAccess', async (orig) => ({ ...(await orig<typeof import('../lib/previewAccess')>()), useMediaPath: (p: string) => p }))

let data: Record<string, string>
vi.stubGlobal('localStorage', {
  getItem: (k: string) => data[k] ?? null,
  setItem: (k: string, v: string) => {
    data[k] = v
  },
})
/** `isTextEntry` checks `instanceof HTMLElement`; node has no DOM, so a small stand-in is enough. */
class FakeElement {
  constructor(public tagName: string, public isContentEditable = false) {}
}
vi.stubGlobal('HTMLElement', FakeElement)

let ui: typeof import('./PreviewZoom')
let z: typeof import('../lib/previewZoom')
let viewer: typeof import('./ViewerPane')

/** Fit is 50%: 16 px of margin per side leaves 200x150 of room for a 400x300 file. */
const G: Geom = { nw: 400, nh: 300, bw: 232, bh: 182 }
const IMG = '/r/photo.png'
const VID = '/r/clip.mp4'

beforeEach(async () => {
  data = {}
  vi.resetModules()
  ui = await import('./PreviewZoom')
  z = await import('../lib/previewZoom')
  viewer = await import('./ViewerPane')
})

const font = () => z.getFontSize()
const scale = (path: string, type: 'image' | 'video') => z.shownScale(z.mediaZoom(path, type))

function key(p: { key: string; code?: string; target?: unknown; repeat?: boolean; isComposing?: boolean }) {
  return {
    code: '', metaKey: true, ctrlKey: false, altKey: false, repeat: false, target: new FakeElement('DIV'), ...p,
  } as Parameters<typeof ui.previewZoomKey>[0]
}

function wheel(p: Partial<WheelEvent>) {
  const e = { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, clientX: 0, clientY: 0, type: 'wheel', ...p, prevented: false }
  return Object.assign(e, { preventDefault: () => void (e.prevented = true) }) as unknown as WheelEvent & { prevented: boolean }
}
function gesture(type: string, scale = 1) {
  const e = { type, scale, clientX: 116, clientY: 91, prevented: false }
  return Object.assign(e, { preventDefault: () => void (e.prevented = true) }) as unknown as Event & { prevented: boolean }
}
const box = { clientHeight: G.bh, getBoundingClientRect: () => ({ left: 0, top: 0, width: G.bw, height: G.bh }) as DOMRect }

describe('the preview body', () => {
  it('zooms images and video and sizes text by font only in the viewer, not in quick look', () => {
    const el = (path: string, zoom?: boolean) => viewer.Body({ path, rev: 0, zoom }) as ReactElement
    expect(el(IMG, true).type).toBe(ui.ZoomMedia)
    expect(el(VID, true).type).toBe(ui.ZoomMedia)
    expect(el('/r/a.ts', true).type).toBe(ui.TextZoom)
    expect(el('/r/a.md', true).type).toBe(ui.TextZoom)
    expect(el(IMG).type).not.toBe(ui.ZoomMedia)
    expect(el('/r/a.ts').type).not.toBe(ui.TextZoom)
    expect((el('/r/song.mp3', true).props as { className: string }).className).toBe('media')
  })

  it('text takes the font size as a CSS variable, with no transform or zoom', () => {
    z.setFontSize(18)
    const html = renderToStaticMarkup(<ui.TextZoom><pre>x</pre></ui.TextZoom>)
    expect(html).toBe('<div class="text-zoom" style="--preview-font:18px"><pre>x</pre></div>')
    expect(html).not.toMatch(/transform|zoom:|scale/)
  })

  it('an image is placed and sized from its zoom, not transformed', () => {
    expect(renderToStaticMarkup(<ui.ZoomMedia path={IMG} src="s" type="image" />)).not.toContain('style')
    z.setGeom(IMG, 'image', G)
    z.setMediaZoom(IMG, 'image', 1)
    const html = renderToStaticMarkup(<ui.ZoomMedia path={IMG} src="s" type="image" />)
    expect(html).toContain(`left:${(G.bw - 400) / 2}px;top:${(G.bh - 300) / 2}px;width:400px;height:300px`)
    expect(html).toContain('class="media zoomable pannable"')
    expect(html).not.toContain('transform')
  })

  it('a video keeps its controls, and pans once zoomed past the pane', () => {
    z.setGeom(VID, 'video', G)
    z.setMediaZoom(VID, 'video', 0.25)
    expect(renderToStaticMarkup(<ui.ZoomMedia path={VID} src="s" type="video" />)).toContain('class="media zoomable"')
    z.setMediaZoom(VID, 'video', 2)
    const html = renderToStaticMarkup(<ui.ZoomMedia path={VID} src="s" type="video" />)
    expect(html).toContain('controls')
    expect(html).toContain('class="media zoomable pannable"')
  })
})

describe('an SVG', () => {
  const SVG = '/r/icon.svg'
  /** A 24x12 icon drawn in a pane 232 wide: 200 of room. */
  const html = () => {
    z.setGeom(SVG, 'image', { nw: 24, nh: 12, bw: 232, bh: 182, fit: 'width' })
    return renderToStaticMarkup(<ui.ZoomMedia path={SVG} src="s" type="image" />)
  }

  it('fills the pane width at Fit, however small it was drawn', () => {
    expect(html()).toContain('left:16px;top:41px;width:200px;height:100px')
  })

  it('starts at Fit whatever zoom pictures were left at, and its own zoom is not saved for them', () => {
    z.setMediaZoom(IMG, 'image', 0.5)
    expect(html()).toContain('width:200px')
    z.stepMediaZoom(SVG, 'image', 1)
    expect(Number(/width:([\d.]+)px/.exec(html())![1])).toBeCloseTo(250)
    expect(z.mediaZoom('/r/next.png', 'image').view.zoom).toBe(0.5)
  })

  it('keeps its zoom in a split pane when the preview forgets its closed tabs', () => {
    const id = z.splitZoomId(SVG)
    z.setMediaZoom(id, 'image', 3)
    z.keepMediaZoom([])
    expect(z.mediaZoom(id, 'image').view.zoom).toBe(3)
    z.forgetMediaZoom(id)
    expect(z.mediaZoom(id, 'image').view.zoom).toBe('fit')
  })
})

describe('what the Preview pane zooms', () => {
  it.each([
    [null, false, false, null],
    ['/r/a.ts', false, false, 'text'],
    [IMG, false, false, 'image'],
    [VID, false, false, 'video'],
    ['/r/a.pdf', false, false, null],
    ['/r/a.md', true, false, null],
    ['/r/a.ts', false, true, null],
    [IMG, false, true, null],
  ] as const)('%s, editing %s, diff tab %s: %s', (path, editing, diff, out) => {
    expect(ui.viewerZoomTarget(path, editing, diff)).toBe(out)
  })

  it('a Diff tab counts as shown for the owner’s comparison and for one the AI asked for, never for a file outside it', async () => {
    const { gitTabState } = await import('./DiffView')
    const changes = { files: [{ path: 'a.ts' }] } as never
    const owner = { aiDiff: null, changes, loadedRepo: '/r', viewMode: 'diff', viewPath: '/r/a.ts' } as const
    expect(gitTabState(owner, '/r', '/r/a.ts').diff).toBe(true)
    expect(gitTabState({ ...owner, viewMode: 'file' }, '/r', '/r/a.ts').diff).toBe(false)
    expect(gitTabState({ ...owner, viewPath: '/r/other.ts' }, '/r', '/r/other.ts').diff).toBe(false)
    const ai = { ...owner, changes: null, aiDiff: { path: '/r/b.ts', repo: '/r', base: 'HEAD~2' }, viewPath: '/r/b.ts' }
    expect(gitTabState(ai, '/r', '/r/b.ts').diff).toBe(true)
    expect(gitTabState(ai, '/r', '/r/b.ts').ai).toEqual(ai.aiDiff)
  })
})

describe('header controls', () => {
  const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map((m) => ({ attrs: m[1], text: m[2] }))

  it('text shows the size in px with - and + that stop at the limits', () => {
    const html = () => renderToStaticMarkup(<ui.ZoomControls path="/r/a.ts" target="text" />)
    expect(buttons(html()).map((b) => b.text)).toEqual(['-', '12 px', '+'])
    z.setFontSize(FONT_MAX)
    expect(buttons(html())[2].attrs).toContain('disabled')
    expect(buttons(html())[0].attrs).not.toContain('disabled')
    z.setFontSize(FONT_MIN)
    expect(buttons(html())[0].attrs).toContain('disabled')
  })

  it('media shows Fit before it loads, then the percentage, with Fit and 100%', () => {
    const html = () => renderToStaticMarkup(<ui.ZoomControls path={IMG} target="image" />)
    expect(buttons(html()).map((b) => b.text)).toEqual(['-', 'Fit', '+', 'Fit', '100%'])
    z.setGeom(IMG, 'image', G)
    expect(buttons(html()).map((b) => b.text)).toEqual(['-', '50%', '+', 'Fit', '100%'])
    expect(buttons(html())[3].attrs).toContain('class="on"')
  })

  it('nothing for audio and PDF', () => {
    expect(renderToStaticMarkup(<ui.ZoomControls path="/r/a.pdf" target={null} />)).toBe('')
  })
})

describe('Cmd-+, Cmd-- and Cmd-0', () => {
  it('step and reset the text size', () => {
    expect(ui.previewZoomKey(key({ key: '=' }), '/r/a.ts', 'text')).toBe(true)
    expect(ui.previewZoomKey(key({ key: '+' }), '/r/a.ts', 'text')).toBe(true)
    expect(font()).toBe(14)
    ui.previewZoomKey(key({ key: '-' }), '/r/a.ts', 'text')
    expect(font()).toBe(13)
    ui.previewZoomKey(key({ key: '0' }), '/r/a.ts', 'text')
    expect(font()).toBe(12)
  })

  it('step and reset media zoom, without touching the text size', () => {
    z.setGeom(IMG, 'image', G)
    ui.previewZoomKey(key({ key: '=' }), IMG, 'image')
    expect(scale(IMG, 'image')).toBeCloseTo(0.625)
    ui.previewZoomKey(key({ key: '-' }), IMG, 'image')
    ui.previewZoomKey(key({ key: '-' }), IMG, 'image')
    expect(scale(IMG, 'image')).toBeCloseTo(0.4)
    ui.previewZoomKey(key({ key: '0' }), IMG, 'image')
    expect(scale(IMG, 'image')).toBe(1)
    expect(font()).toBe(12)
  })

  it.each([
    ['an input', new FakeElement('INPUT')],
    ['a textarea (the note editor)', new FakeElement('TEXTAREA')],
    ['a select', new FakeElement('SELECT')],
    ['contenteditable', new FakeElement('DIV', true)],
  ])('do nothing while %s has focus', (_, target) => {
    expect(ui.previewZoomKey(key({ key: '=', target }), '/r/a.ts', 'text')).toBe(false)
    expect(font()).toBe(12)
  })

  it('do nothing on a held key, during composition, or for a preview that does not zoom', () => {
    expect(ui.previewZoomKey(key({ key: '=', repeat: true }), '/r/a.ts', 'text')).toBe(false)
    expect(ui.previewZoomKey(key({ key: '=', isComposing: true }), '/r/a.ts', 'text')).toBe(false)
    expect(ui.previewZoomKey(key({ key: '=' }), '/r/a.pdf', null)).toBe(false)
    expect(font()).toBe(12)
  })
})

describe('wheel and pinch', () => {
  it('a plain wheel scrolls text; Cmd or Ctrl with the wheel changes its size', () => {
    const input = ui.textZoomInput({ clientHeight: 500 })
    const plain = wheel({ deltaY: -200 })
    input.onWheel(plain)
    expect(plain.prevented).toBe(false)
    expect(font()).toBe(12)
    const cmd = wheel({ deltaY: -200, metaKey: true })
    input.onWheel(cmd)
    expect(cmd.prevented).toBe(true)
    expect(font()).toBe(13)
    input.onWheel(wheel({ deltaY: 200, ctrlKey: true }))
    expect(font()).toBe(12)
  })

  it('a pinch scales text from its size at the start of the gesture, and drops the wheel events it sends', () => {
    const input = ui.textZoomInput({ clientHeight: 500 })
    const start = gesture('gesturestart')
    input.onGesture(start)
    expect(start.prevented).toBe(true)
    input.onWheel(wheel({ deltaY: -200, ctrlKey: true }))
    expect(font()).toBe(12)
    const change = gesture('gesturechange', 1.5)
    input.onGesture(change)
    expect(change.prevented).toBe(true)
    expect(font()).toBe(18)
    input.onGesture(gesture('gesturechange', 100))
    expect(font()).toBe(FONT_MAX)
    input.onGesture(gesture('gestureend'))
  })

  it('a plain wheel zooms an image at the cursor and Shift-wheel pans it', () => {
    z.setGeom(IMG, 'image', G)
    z.setMediaZoom(IMG, 'image', 1)
    const input = ui.mediaZoomInput(box, IMG, 'image')
    const before = z.mediaZoom(IMG, 'image').view
    const up = wheel({ deltaY: -50, clientX: 30, clientY: 40 })
    input.onWheel(up)
    expect(up.prevented).toBe(true)
    const after = z.mediaZoom(IMG, 'image').view
    const k = (after.zoom as number) / (before.zoom as number)
    expect(k).toBeGreaterThan(1)
    expect(30 - after.x).toBeCloseTo((30 - before.x) * k)
    input.onWheel(wheel({ deltaY: 30, shiftKey: true }))
    expect(z.mediaZoom(IMG, 'image').view).toMatchObject({ zoom: after.zoom, y: after.y - 30 })
  })

  it('a pinch zooms media by the gesture scale once, ignoring its wheel events', () => {
    z.setGeom(VID, 'video', G)
    z.setMediaZoom(VID, 'video', 1)
    const input = ui.mediaZoomInput(box, VID, 'video')
    input.onGesture(gesture('gesturestart'))
    input.onWheel(wheel({ deltaY: -50, ctrlKey: true }))
    expect(scale(VID, 'video')).toBe(1)
    input.onGesture(gesture('gesturechange', 2))
    expect(scale(VID, 'video')).toBeCloseTo(2)
    input.onGesture(gesture('gesturechange', 3))
    expect(scale(VID, 'video')).toBeCloseTo(3)
    input.onGesture(gesture('gestureend'))
    input.onWheel(wheel({ deltaY: -50, ctrlKey: true }))
    expect(scale(VID, 'video')).toBeGreaterThan(3)
    expect(font()).toBe(12)
  })
})

describe('header buttons do what they say', () => {
  const by = (bs: { label: string }[], label: string) => bs.find((b) => b.label === label) as ReturnType<typeof ui.textZoomButtons>[number]

  it('Fit picks Fit, and the percentage and 100% pick 100%', () => {
    z.setGeom(IMG, 'image', G)
    z.setMediaZoom(IMG, 'image', 3)
    by(ui.mediaZoomButtons(IMG, 'image', z.mediaZoom(IMG, 'image')), 'Fit').onClick()
    expect(z.mediaZoom(IMG, 'image').view.zoom).toBe('fit')
    by(ui.mediaZoomButtons(IMG, 'image', z.mediaZoom(IMG, 'image')), '50%').onClick()
    expect(z.mediaZoom(IMG, 'image').view.zoom).toBe(1)
    z.setMediaZoom(IMG, 'image', 'fit')
    by(ui.mediaZoomButtons(IMG, 'image', z.mediaZoom(IMG, 'image')), '100%').onClick()
    expect(z.mediaZoom(IMG, 'image').view.zoom).toBe(1)
  })

  it('- and + step the zoom and stop at the limits', () => {
    z.setGeom(IMG, 'image', G)
    const bs = () => ui.mediaZoomButtons(IMG, 'image', z.mediaZoom(IMG, 'image'))
    by(bs(), '+').onClick()
    expect(scale(IMG, 'image')).toBeCloseTo(0.625)
    by(bs(), '-').onClick()
    expect(scale(IMG, 'image')).toBeCloseTo(0.5)
    z.setMediaZoom(IMG, 'image', ZOOM_MIN)
    expect(by(bs(), '-').disabled).toBe(true)
    expect(by(bs(), '+').disabled).toBe(false)
    z.setMediaZoom(IMG, 'image', ZOOM_MAX)
    expect(by(bs(), '+').disabled).toBe(true)
    expect(by(bs(), '-').disabled).toBe(false)
  })

  it('no 100% for a file without a pixel size, and its tooltip says what 100% is', () => {
    z.setGeom(IMG, 'image', G)
    expect(by(ui.mediaZoomButtons(IMG, 'image', z.mediaZoom(IMG, 'image')), '100%').title).toBe('100%: one image pixel per point')
    z.setGeom('/r/logo.svg', 'image', { nw: 0, nh: 0, bw: 232, bh: 182 })
    expect(ui.mediaZoomButtons('/r/logo.svg', 'image', z.mediaZoom('/r/logo.svg', 'image')).map((b) => b.label)).toEqual(['-', '100%', '+', 'Fit'])
  })

  it('text: - and + step one pixel, the size resets to 12', () => {
    by(ui.textZoomButtons(font()), '+').onClick()
    expect(font()).toBe(13)
    by(ui.textZoomButtons(font()), '13 px').onClick()
    expect(font()).toBe(12)
    by(ui.textZoomButtons(font()), '-').onClick()
    expect(font()).toBe(11)
  })
})

describe('dragging', () => {
  const ptr = (p: Partial<PointerEvent>) => ({ button: 0, buttons: 1, clientX: 100, clientY: 100, pointerId: 7, ...p })

  function zoomed() {
    z.setGeom(IMG, 'image', G)
    z.setMediaZoom(IMG, 'image', 2)
    return z.mediaZoom(IMG, 'image').view
  }

  it('a primary-button drag past the slop pans with the pointer and captures it once', () => {
    const v = zoomed()
    const d = ui.mediaDrag(IMG, 'image')
    const captured: number[] = []
    d.down(ptr({}), true, 500)
    d.move(ptr({ clientX: 101 }), (id) => captured.push(id))
    expect(z.mediaZoom(IMG, 'image').view).toEqual(v)
    d.move(ptr({ clientX: 110, clientY: 95 }), (id) => captured.push(id))
    d.move(ptr({ clientX: 120, clientY: 95 }), (id) => captured.push(id))
    expect(captured).toEqual([7])
    expect(z.mediaZoom(IMG, 'image').view).toMatchObject({ x: v.x + 20, y: v.y - 5 })
  })

  it('ignores other buttons, a pane that cannot pan, and moves after the button is up', () => {
    const v = zoomed()
    const d = ui.mediaDrag(IMG, 'image')
    d.down(ptr({ button: 2 }), true, 500)
    d.move(ptr({ clientX: 150 }), () => {})
    d.down(ptr({}), false, 500)
    d.move(ptr({ clientX: 150 }), () => {})
    d.down(ptr({}), true, 500)
    d.up()
    d.move(ptr({ clientX: 150 }), () => {})
    d.down(ptr({}), true, 500)
    d.move(ptr({ clientX: 150, buttons: 0 }), () => {})
    d.move(ptr({ clientX: 160 }), () => {})
    expect(z.mediaZoom(IMG, 'image').view).toEqual(v)
  })

  it('a video pans from above its controls strip, never from it', () => {
    z.setGeom(VID, 'video', G)
    z.setMediaZoom(VID, 'video', 2)
    const v = z.mediaZoom(VID, 'video').view
    const d = ui.mediaDrag(VID, 'video')
    d.down(ptr({ clientY: 470 }), true, 500)
    d.move(ptr({ clientY: 400 }), () => {})
    expect(z.mediaZoom(VID, 'video').view).toEqual(v)
    d.down(ptr({ clientY: 100 }), true, 500)
    d.move(ptr({ clientY: 90 }), () => {})
    expect(z.mediaZoom(VID, 'video').view.y).toBe(v.y - 10)
  })
})

describe('listeners', () => {
  function fakeTarget() {
    const added: { type: string; options: unknown; fn: (e: unknown) => void }[] = []
    const removed: string[] = []
    return {
      added,
      removed,
      clientHeight: G.bh,
      getBoundingClientRect: box.getBoundingClientRect,
      addEventListener: (type: string, fn: (e: unknown) => void, options?: unknown) => void added.push({ type, fn, options }),
      removeEventListener: (type: string) => void removed.push(type),
    }
  }

  it('the wheel listener is not passive and the gesture listeners are added and removed', () => {
    const t = fakeTarget()
    const off = ui.attachTextZoom(t)
    expect(t.added.map((a) => [a.type, a.options])).toEqual([
      ['wheel', { passive: false }], ['gesturestart', undefined], ['gesturechange', undefined], ['gestureend', undefined],
    ])
    off()
    expect(t.removed).toEqual(['wheel', 'gesturestart', 'gesturechange', 'gestureend'])
  })

  it('a media target zooms from the wheel and pinches through its listeners', () => {
    z.setGeom(IMG, 'image', G)
    z.setMediaZoom(IMG, 'image', 1)
    const t = fakeTarget()
    ui.attachMediaZoom(t, IMG, 'image')
    const on = (type: string) => t.added.find((a) => a.type === type)!.fn
    on('wheel')(wheel({ deltaY: -50 }))
    expect(scale(IMG, 'image')).toBeGreaterThan(1)
    const s1 = scale(IMG, 'image')!
    on('gesturestart')(gesture('gesturestart'))
    on('gesturechange')(gesture('gesturechange', 2))
    expect(scale(IMG, 'image')).toBeCloseTo(s1 * 2)
  })

  it('a text target changes the size from Cmd-wheel through its listener', () => {
    const t = fakeTarget()
    ui.attachTextZoom(t)
    t.added.find((a) => a.type === 'wheel')!.fn(wheel({ deltaY: -100, metaKey: true }))
    expect(font()).toBe(13)
  })
})

describe('reading position', () => {
  /** A text body: 8 px padding, 500 lines at line height 1.5; its height follows the font size. */
  function body() {
    return {
      scrollTop: 0,
      get scrollHeight() {
        return 16 + 500 * 1.5 * font()
      },
    }
  }
  const topLine = (b: { scrollTop: number }) => (b.scrollTop - 8) / (1.5 * font())

  it('the line at the top stays at the top when the size doubles or halves', () => {
    const b = body()
    b.scrollTop = 8 + 200 * 1.5 * font()
    for (const size of [24, 9, 40]) {
      const before = { top: b.scrollTop, height: b.scrollHeight }
      z.setFontSize(size)
      ui.restoreReadingPosition(b, before)
      expect(Math.abs(topLine(b) - 200)).toBeLessThan(1)
    }
  })

  it('other tabs’ saved positions scale with the size, the shown one is left alone', async () => {
    const { scaleScrolls } = await import('../ViewerTabs')
    const saved = new Map([['/r/a.ts', 300], ['/r/b.ts', 50]])
    scaleScrolls(saved, 2, '/r/b.ts')
    expect([...saved]).toEqual([['/r/a.ts', 600], ['/r/b.ts', 50]])
    scaleScrolls(saved, NaN, null)
    scaleScrolls(saved, 0, null)
    expect(saved.get('/r/a.ts')).toBe(600)
  })
})
