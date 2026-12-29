import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'
import type { Scroll } from './swipe'

const prompt = vi.hoisted(() => ({ asked: 0, answer: true }))
const disk = vi.hoisted(() => ({ gone: new Set<string>(), claims: 0 }))
vi.mock('./unsavedPrompt', () => ({ confirmUnsaved: async () => (prompt.asked++, prompt.answer) }))
vi.mock('./api', () => ({
  api: {
    stat: async (p: string) => (disk.gone.has(p) ? Promise.reject('gone') : { size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
    claimSwipe: async () => void disk.claims++,
  },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }))
vi.mock('@tauri-apps/api/menu', () => ({}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: async () => false }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.stubGlobal('getComputedStyle', (el: FakeBox) => ({ overflowX: el.overflowX }))

interface FakeBox {
  tagName: string
  scrollTop: number
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
  overflowX: string
  className: string
  parentElement: FakeBox | null
  style: { transform: string }
  onScroll: () => void
  closest: (selector: string) => FakeBox | null
  addEventListener: (type: string, fn: () => void) => void
  removeEventListener: () => void
}

/** A box 100 wide; `closest` knows only class selectors, which is all the code asks for. */
function box(p: Partial<FakeBox> = {}): FakeBox {
  const b: FakeBox = {
    tagName: 'DIV', scrollTop: 0, scrollLeft: 0, scrollWidth: 100, clientWidth: 100, overflowX: 'auto', className: '', parentElement: null,
    style: { transform: '' }, onScroll: () => undefined, ...p,
    closest: (selector) => {
      const has = selector.split('.').filter(Boolean).every((c) => b.className.split(' ').includes(c))
      return has ? b : (b.parentElement?.closest(selector) ?? null)
    },
    addEventListener: (_, fn) => void (b.onScroll = fn),
    removeEventListener: () => undefined,
  }
  return b
}

let swipe: typeof import('./swipe')
let s: typeof import('./store')
let notes: typeof import('./noteSaver')
let now: number
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(async () => {
  vi.resetModules()
  prompt.asked = 0
  prompt.answer = true
  disk.gone.clear()
  disk.claims = 0
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  swipe = await import('./swipe')
  s = await import('./store')
  notes = await import('./noteSaver')
})

/** The fingers over `target`, read by the swipes with `act`. */
function hand(target: FakeBox, act?: typeof import('./swipe').swipeActions) {
  const at = { target }
  const read = swipe.swipeInput(() => at.target as never, act)
  const send = (kind: Scroll['kind'], dx = 0, dy = 0, extra: Partial<Scroll> = {}) => read({ kind, x: 5, y: 5, dx, dy, plain: true, pages: true, ...extra })
  /** Touches down and moves by `dx`, `dy` in ten steps, without lifting. */
  const drag = async (dx: number, dy: number, extra?: Partial<Scroll>) => {
    send('touch', 0, 0, extra)
    send('begin', 0, 0, extra)
    for (let i = 0; i < 10; i++) send('move', dx / 10, dy / 10, extra)
    await settle()
  }
  const swipeBy = async (dx: number, dy: number, extra?: Partial<Scroll>) => {
    await drag(dx, dy, extra)
    send('lift', 0, 0, extra)
    await settle()
  }
  return { at, send, drag, swipeBy }
}

/** A pane whose body rested for a second, and what its swipes asked for. */
function pane(over: Partial<FakeBox> = {}, names: { back: string | null; forward: string | null } = { back: '/a/old.md', forward: '/a/new.md' }) {
  const did: string[] = []
  const can = { close: true }
  const body = box(over)
  const off = swipe.registerPane(body as never, 'viewer', '/a/x.md')
  now += 1000
  const h = hand(body, {
    target: async (_, dir) => (dir < 0 ? names.back : names.forward),
    go: async (_, dir) => void did.push(dir < 0 ? 'back' : 'forward'),
    canClose: () => can.close,
    close: () => void did.push('close'),
    claim: () => void did.push('claim'),
  })
  return { ...h, body, did, can, off, acts: () => did.filter((d) => d !== 'claim') }
}

describe('a sideways swipe', () => {
  it('goes back to the right and forward to the left, only when the fingers lift', async () => {
    const p = pane()
    await p.drag(150, 0)
    expect(p.acts()).toEqual([])
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual(['back'])
    await p.swipeBy(-150, 0)
    expect(p.acts()).toEqual(['back', 'forward'])
  })

  it('acts from 100 px on, by where the fingers are when they lift', async () => {
    const p = pane()
    await p.swipeBy(99, 0)
    expect(p.acts()).toEqual([])
    await p.drag(200, 0)
    p.send('move', -150, 0)
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual([])
    await p.swipeBy(100, 0)
    expect(p.acts()).toEqual(['back'])
  })

  it('does nothing when cancelled, with a modifier key, or outside a pane that shows a file', async () => {
    const p = pane()
    await p.drag(150, 0)
    p.send('cancel')
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual([])
    p.did.length = 0
    await p.swipeBy(150, 0, { plain: false })
    p.at.target = box()
    await p.swipeBy(150, 0)
    p.at.target = box({ tagName: 'IFRAME', parentElement: p.body })
    await p.swipeBy(150, 0)
    expect(p.did).toEqual([])
    expect(swipe.getHint()).toBeNull()
  })

  it('is off while "Swipe between pages" is off, and closing is not', async () => {
    const p = pane()
    await p.swipeBy(150, 0, { pages: false })
    expect(p.did).toEqual([])
    await p.swipeBy(0, 150, { pages: false })
    expect(p.acts()).toEqual(['close'])
  })

  it('does nothing when the pane shows another file by the time the fingers lift', async () => {
    const p = pane()
    await p.drag(150, 0)
    p.off()
    swipe.registerPane(p.body as never, 'viewer', '/a/other.md')
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual([])
  })
})

describe('the direction', () => {
  it('is sideways when at least twice as wide as tall', async () => {
    const p = pane()
    await p.swipeBy(150, 75)
    expect(p.acts()).toEqual(['back'])
    // Taller than that it is a pull, here one too short to close.
    await p.swipeBy(150, 80)
    expect(p.acts()).toEqual(['back'])
    await p.swipeBy(150, 110)
    expect(p.acts()).toEqual(['back', 'close'])
  })

  it('is chosen once, after 10 px', async () => {
    const p = pane()
    p.send('begin', 9, 0)
    p.send('move', 0, 30)
    p.send('move', 300, 0)
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual([])
    p.send('begin', 0, 10)
    p.send('move', 400, 0)
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual([])
    p.send('begin', 10, 0)
    p.send('move', 100, 400)
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual(['back'])
  })
})

describe('wide content', () => {
  it('scrolls, and swipes only when it was at that edge as the fingers touched down', async () => {
    const p = pane()
    const code = box({ scrollWidth: 500, scrollLeft: 200, parentElement: p.body })
    p.at.target = code
    p.send('touch')
    code.scrollLeft = 0
    p.send('begin', 150, 0)
    p.send('lift')
    await settle()
    expect(p.did).toEqual([])
    await p.swipeBy(-150, 0)
    expect(p.did).toEqual([])
    await p.swipeBy(150, 0)
    expect(p.acts()).toEqual(['back'])
    code.scrollLeft = 400
    await p.swipeBy(-150, 0)
    expect(p.acts()).toEqual(['back', 'forward'])
  })

  it('counts the file around the box too, but not text cut off by an ellipsis', async () => {
    const p = pane({ scrollWidth: 500 })
    p.at.target = box({ parentElement: p.body })
    await p.swipeBy(-150, 0)
    expect(p.did).toEqual([])
    p.body.scrollWidth = 100
    p.at.target = box({ scrollWidth: 500, overflowX: 'hidden', parentElement: p.body })
    await p.swipeBy(-150, 0)
    expect(p.acts()).toEqual(['forward'])
  })

  it('a picture zoomed past the pane stays, one that fits is swiped', async () => {
    const p = pane()
    p.at.target = box({ className: 'media zoomable pannable', parentElement: p.body })
    await p.swipeBy(150, 0)
    expect(p.did).toEqual([])
    p.at.target = box({ className: 'media zoomable', parentElement: p.body })
    await p.swipeBy(150, 0)
    expect(p.acts()).toEqual(['back'])
  })
})

describe('a pull down', () => {
  it('closes from 100 px on, when the fingers lift', async () => {
    const p = pane()
    await p.swipeBy(0, 99)
    expect(p.acts()).toEqual([])
    await p.drag(0, 150)
    expect(p.acts()).toEqual([])
    p.send('lift')
    await settle()
    expect(p.acts()).toEqual(['close'])
  })

  it('never closes when the file, or a box in it, was below its top at touch-down', async () => {
    const p = pane({ scrollTop: 1 })
    p.send('touch')
    p.body.scrollTop = 0
    p.send('begin', 0, 150)
    p.send('lift')
    p.at.target = box({ scrollTop: 5, parentElement: p.body })
    await p.swipeBy(0, 150)
    expect(p.did).toEqual([])
  })

  it('closes only when the file was still for 400 ms at touch-down', async () => {
    const p = pane()
    p.body.onScroll()
    now += 399
    p.send('touch')
    now += 500
    p.send('begin', 0, 150)
    p.send('lift')
    await settle()
    expect(p.did).toEqual([])
    p.body.onScroll()
    now += 400
    await p.swipeBy(0, 150)
    expect(p.acts()).toEqual(['close'])
  })

  it('never closes on a scroll up of the fingers, or a picture, where a vertical scroll zooms', async () => {
    const p = pane()
    await p.swipeBy(0, -150)
    p.at.target = box({ className: 'media zoomable', parentElement: p.body })
    await p.swipeBy(0, 150)
    expect(p.did).toEqual([])
  })
})

describe('the feedback', () => {
  it('names the file a swipe leads to, solid from 100 px on, and goes when the fingers lift', async () => {
    const p = pane()
    await p.drag(60, 0)
    expect(swipe.getHint()).toEqual({ pane: 'viewer', at: 'left', text: 'Back: old.md', solid: false })
    p.send('move', 40, 0)
    expect(swipe.getHint()).toMatchObject({ solid: true })
    p.send('move', -10, 0)
    expect(swipe.getHint()).toMatchObject({ solid: false })
    p.send('lift')
    expect(swipe.getHint()).toBeNull()
    await p.drag(-60, 0)
    expect(swipe.getHint()).toEqual({ pane: 'viewer', at: 'right', text: 'Forward: new.md', solid: false })
  })

  it('moves the page with a pull, up to 48 px, and says when letting go closes', async () => {
    const p = pane()
    await p.drag(0, 50)
    expect(p.body.style.transform).toBe('translateY(24px)')
    expect(swipe.getHint()).toEqual({ pane: 'viewer', at: 'top', text: 'Pull to close', solid: false })
    p.send('move', 0, 250)
    expect(p.body.style.transform).toBe('translateY(48px)')
    expect(swipe.getHint()).toMatchObject({ text: 'Let go to close', solid: true })
    p.send('cancel')
    expect(p.body.style.transform).toBe('')
    expect(swipe.getHint()).toBeNull()
  })

  it('shows nothing, does nothing and leaves the scroll to the page when there is nowhere to go', async () => {
    const p = pane({}, { back: null, forward: null })
    p.can.close = false
    for (const [dx, dy] of [[150, 0], [-150, 0], [0, 150]]) {
      await p.drag(dx, dy)
      expect(swipe.getHint()).toBeNull()
      expect(p.body.style.transform).toBe('')
      p.send('lift')
      await settle()
    }
    expect(p.did).toEqual([])
  })

  it('keeps the rest of a swipe and its glide from the page once it is one', async () => {
    const p = pane()
    p.send('begin', 5, 0)
    expect(p.did).toEqual([])
    p.send('move', 5, 0)
    await settle()
    expect(p.did).toEqual(['claim'])
  })
})

describe('what a swipe does to the open files', () => {
  const ONE = '/a/one.md'
  const TWO = '/a/two.md'
  const THREE = '/a/three.md'
  const SPLIT = '/a/split.md'
  const open = () => s.getApp().tabs.tabs.map((t) => t.path)
  const shown = () => s.getApp().selected
  let closedPanes: string[]

  beforeEach(async () => {
    closedPanes = []
    const { setDock } = await import('./dock')
    const panels = ['viewer', 'split:1'].map((id) => ({
      id, params: id === 'viewer' ? {} : { path: SPLIT, direction: 'below', owner: true }, api: { close: () => void closedPanes.push(id) },
    }))
    // The focus is in the preview: a swipe acts on the pane under the pointer all the same.
    setDock({ panels, activePanel: panels[0], getPanel: (id: string) => panels.find((p) => p.id === id) } as unknown as DockviewApi)
    await s.setRoot('/a')
    s.openFile(ONE, true)
    s.openDir('/a/docs')
    s.openFile(TWO, true)
  })

  /** The fingers over `id` while it shows `path`, with the real actions. */
  const over = (id: string, path: string) => {
    const body = box()
    swipe.registerPane(body as never, id, path)
    now += 1000
    return hand(body)
  }

  /** An unsaved edit in the note editor of `path`; `write` is the save. */
  function edit(path: string, write: () => Promise<number>) {
    const saver = new notes.NoteSaver(write, () => undefined, { text: '', mtime: 1, crlf: false })
    notes.trackSaver(path, saver)
    saver.edit('typed')
    return saver
  }

  it('goes through the files the toolbar arrows keep, past folders, and stops at the first and last', async () => {
    await over('viewer', TWO).swipeBy(150, 0)
    expect(shown()).toBe(ONE)
    const at = s.getApp().history
    await over('viewer', ONE).swipeBy(150, 0)
    expect(s.getApp().history).toBe(at)
    await s.navigateHistory(1)
    await s.navigateHistory(1)
    expect(shown()).toBe(TWO)
    await over('viewer', TWO).swipeBy(-150, 0)
    expect(shown()).toBe(TWO)
  })

  it('opens a closed file again, and skips one that is gone, in the label too', async () => {
    s.openFile(THREE, true)
    await s.closeFileTab(TWO)
    expect(open()).toEqual([ONE, THREE])
    const back = over('viewer', THREE)
    await back.drag(150, 0)
    expect(swipe.getHint()?.text).toBe('Back: two.md')
    back.send('lift')
    await settle()
    expect(shown()).toBe(TWO)
    expect(open()).toContain(TWO)
    await s.navigateHistory(1)
    disk.gone.add(TWO)
    const skip = over('viewer', THREE)
    await skip.drag(150, 0)
    expect(swipe.getHint()?.text).toBe('Back: one.md')
    skip.send('lift')
    await settle()
    expect(shown()).toBe(ONE)
  })

  it('a split pane has a list of its own, with only its file: no swipe moves it or the preview', async () => {
    const h = over('split:1', SPLIT)
    await h.drag(150, 0)
    expect(swipe.getHint()).toBeNull()
    h.send('lift')
    await settle()
    expect(shown()).toBe(TWO)
    expect(disk.claims).toBe(0)
  })

  it('a pull closes the shown file, and Reopen Closed Tab brings it back', async () => {
    await over('viewer', TWO).swipeBy(0, 150)
    expect(open()).toEqual([ONE])
    expect(closedPanes).toEqual([])
    await (await import('./reopenTab')).reopenClosedTab()
    expect(shown()).toBe(TWO)
  })

  it('a pull on a split pane closes that pane, not the focused preview, and remembers it', async () => {
    await over('split:1', SPLIT).swipeBy(0, 150)
    expect(closedPanes).toEqual(['split:1'])
    expect(open()).toEqual([ONE, TWO])
    expect((await import('./closedTabs')).takeClosed('/a')).toMatchObject({ kind: 'split', path: SPLIT, direction: 'below' })
  })

  it('a pull asks about edits that cannot be saved, as Cmd-W does', async () => {
    edit(TWO, async () => Promise.reject('CHANGED_ON_DISK'))
    prompt.answer = false
    await over('viewer', TWO).swipeBy(0, 150)
    expect(prompt.asked).toBe(1)
    expect(open()).toEqual([ONE, TWO])
    prompt.answer = true
    await over('viewer', TWO).swipeBy(0, 150)
    expect(open()).toEqual([ONE])
  })

  it('back saves an unsaved note first, and leaves one that cannot be saved open with a notice', async () => {
    let fail = true
    const saver = edit(TWO, async () => (fail ? Promise.reject('CHANGED_ON_DISK') : 2))
    await over('viewer', TWO).swipeBy(150, 0)
    expect(shown()).toBe(TWO)
    expect(saver.text).toBe('typed')
    expect(s.getApp().tabNotice).toContain('"two.md" could not be saved')
    fail = false
    saver.edit('typed more')
    await over('viewer', TWO).swipeBy(150, 0)
    expect(saver.dirty).toBe(false)
    expect(shown()).toBe(ONE)
  })
})
