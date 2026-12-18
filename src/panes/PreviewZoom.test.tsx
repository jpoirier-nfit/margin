import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FIT_MARGIN, FONT_MAX, FONT_MIN, ZOOM_STEP, type Geom } from '../lib/zoom'

vi.mock('../lib/api', () => ({ api: { assetUrl: (p: string) => `asset://${p}` } }))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))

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

const G: Geom = { nw: 400, nh: 300, bw: 200 + 2 * FIT_MARGIN, bh: 150 + 2 * FIT_MARGIN }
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

  it('a video keeps its controls and is never dragged', () => {
    z.setGeom(VID, 'video', G)
    z.setMediaZoom(VID, 'video', 2)
    const html = renderToStaticMarkup(<ui.ZoomMedia path={VID} src="s" type="video" />)
    expect(html).toContain('controls')
    expect(html).toContain('class="media zoomable"')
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
    expect(scale(IMG, 'image')).toBeCloseTo(0.5 * ZOOM_STEP)
    ui.previewZoomKey(key({ key: '-' }), IMG, 'image')
    ui.previewZoomKey(key({ key: '-' }), IMG, 'image')
    expect(scale(IMG, 'image')).toBeCloseTo(0.5 / ZOOM_STEP)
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
    input.onGesture(gesture('gesturestart'))
    input.onWheel(wheel({ deltaY: -200, ctrlKey: true }))
    expect(font()).toBe(12)
    input.onGesture(gesture('gesturechange', 1.5))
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
