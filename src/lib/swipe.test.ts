import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SwipePane, SwipeView, Touch } from './swipe'

const host = vi.hoisted(() => ({ asked: 0, answer: true, gone: [] as string[], dropped: [] as number[], send: (_: { payload: unknown }) => {} }))
vi.mock('./unsavedPrompt', () => ({ confirmUnsaved: async () => (host.asked++, host.answer) }))
vi.mock('@tauri-apps/api/menu', () => ({}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, fn: typeof host.send) => {
    if (name === 'swipe-touch') host.send = fn
    return () => undefined
  },
}))
vi.mock('./api', () => ({
  api: {
    stat: async (p: string) => (host.gone.includes(p) ? Promise.reject('gone') : { size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
    swipeDrop: async (touch: number) => void host.dropped.push(touch),
  },
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.stubGlobal('getComputedStyle', (el: FakeBox) => ({ overflowX: el.overflowX }))
let under: FakeBox | null = null
vi.stubGlobal('document', { activeElement: null, elementFromPoint: () => under })

interface FakeBox {
  tagName: string
  scrollTop: number
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
  overflowX: string
  className: string
  parentElement: FakeBox | null
  closest: (selector: string) => FakeBox | null
}

/** A box 100 wide; `closest` knows only class selectors, which is all the code asks for. */
function box(p: Partial<FakeBox> = {}): FakeBox {
  const b: FakeBox = {
    tagName: 'DIV', scrollTop: 0, scrollLeft: 0, scrollWidth: 100, clientWidth: 100, overflowX: 'auto', className: '', parentElement: null, ...p,
    closest: (selector) => {
      const has = selector.split('.').filter(Boolean).every((c) => b.className.split(' ').includes(c))
      return has ? b : (b.parentElement?.closest(selector) ?? null)
    },
  }
  return b
}

let swipe: typeof import('./swipe')
let now = 0
let touch = 0
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(async () => {
  vi.resetModules()
  Object.assign(host, { asked: 0, answer: true, gone: [], dropped: [] })
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  swipe = await import('./swipe')
})

/** Sends one step of a touch, 16 ms after the last. */
function send(step: Touch['step'], dx = 0, dy = 0, extra: Partial<Touch> = {}) {
  now += 16
  if (step === 'down') touch++
  host.send({ payload: { touch, step, dx, dy, x: 5, y: 5, keys: false, pages: true, ...extra } })
}
/** Fingers down on `target` and moved by (x, y) in ten steps, not lifted yet. */
async function drag(target: FakeBox, x: number, y: number, extra: Partial<Touch> = {}) {
  under = target
  send('down', 0, 0, extra)
  for (let i = 0; i < 10; i++) send('move', x / 10, y / 10, extra)
  await settle()
}
async function lift() {
  send('up')
  await settle()
}
async function fling(target: FakeBox, x: number, y: number, extra: Partial<Touch> = {}) {
  await drag(target, x, y, extra)
  await lift()
}

/** A body with the swipes attached. Without `real`, `did` gets what was asked for. */
function pane(over: Partial<FakeBox> = {}, real?: SwipePane) {
  const did: string[] = []
  const views: (SwipeView | null)[] = []
  const on: Record<string, (e: unknown) => void> = {}
  const options: Record<string, unknown> = {}
  const state = { file: '/a/shown.md', closes: true, near: { [-1]: '/a/old.md', 1: '/a/new.md' } as Record<number, string | null> }
  const body = Object.assign(box(over), {
    contains: (el: FakeBox | null) => {
      for (let e = el; e; e = e.parentElement) if (e === (body as FakeBox)) return true
      return false
    },
    addEventListener: (type: string, fn: (e: unknown) => void, o: unknown) => {
      on[type] = fn
      options[type] = o
    },
    removeEventListener: () => undefined,
  })
  const fake: SwipePane = {
    file: () => state.file,
    find: async (dir) => {
      const path = state.near[dir]
      return path ? { path, go: () => did.push(dir < 0 ? 'back' : 'forward') } : null
    },
    closes: () => state.closes,
    close: () => did.push('close'),
  }
  const detach = swipe.attachSwipes(body as never, real ?? fake, (v) => views.push(v))
  /** One wheel event; true when the swipe took it from the scroll. */
  const wheel = () => {
    now += 16
    const e = { timeStamp: now, preventDefault: vi.fn(), stopPropagation: vi.fn() }
    on.wheel(e)
    return e.preventDefault.mock.calls.length > 0 && e.stopPropagation.mock.calls.length > 0
  }
  return { body: body as FakeBox, did, state, detach, wheel, options, scrolled: () => on.scroll({}), view: () => views[views.length - 1] ?? null }
}

describe('a sideways swipe', () => {
  it('goes back to the right and forward to the left, only when the fingers lift', async () => {
    const p = pane()
    await drag(p.body, 200, 0)
    expect(p.did).toEqual([])
    await lift()
    expect(p.did).toEqual(['back'])
    await drag(p.body, -200, 0)
    expect(p.did).toEqual(['back'])
    await lift()
    expect(p.did).toEqual(['back', 'forward'])
  })

  it('acts at 100 px on release, however far it went before', async () => {
    const p = pane()
    await fling(p.body, 99, 0)
    await drag(p.body, 200, 0)
    send('move', -101)
    await lift()
    expect(p.did).toEqual([])
    await fling(p.body, 100, 0)
    expect(p.did).toEqual(['back'])
  })

  it('does nothing when the touch is cancelled, or a modifier key is held', async () => {
    const p = pane()
    await drag(p.body, 200, 0)
    send('cancel')
    await settle()
    expect(p.view()).toBeNull()
    await fling(p.body, 200, 0, { keys: true })
    expect(p.did).toEqual([])
  })

  it('is off when "Swipe between pages" is off for two fingers; closing is not', async () => {
    const p = pane()
    await fling(p.body, 200, 0, { pages: false })
    await fling(p.body, -200, 0, { pages: false })
    expect(p.did).toEqual([])
    await fling(p.body, 0, 200, { pages: false })
    expect(p.did).toEqual(['close'])
  })

  it('leaves alone a file that was put there since the fingers came down', async () => {
    const p = pane()
    await drag(p.body, 200, 0)
    p.state.file = '/a/by-the-ai.md'
    await lift()
    await drag(p.body, 0, 200)
    p.state.file = '/a/another.md'
    await lift()
    expect(p.did).toEqual([])
  })
})

describe('the direction', () => {
  it('is sideways only when at least twice as wide as tall', async () => {
    const p = pane()
    await fling(p.body, 200, 100)
    expect(p.did).toEqual(['back'])
    await fling(p.body, 190, 100)
    expect(p.did).toEqual(['back', 'close'])
  })

  it('is chosen after 10 px, once', async () => {
    const p = pane()
    under = p.body
    send('down')
    send('move', 0, 9)
    expect(p.view()).toBeNull()
    send('move', 40, 0)
    send('move', 0, 300)
    await lift()
    expect(p.did).toEqual([])
    await drag(p.body, 0, 20)
    send('move', 400, 0)
    await lift()
    expect(p.did).toEqual([])
  })

  it('of a plain scroll is reported once, and the rest of that touch is not wanted', async () => {
    const p = pane()
    await fling(p.body, 0, -300)
    expect(host.dropped).toEqual([touch])
    expect(p.did).toEqual([])
  })
})

describe('the glide and the wheel', () => {
  it('a wheel mouse never swipes: wheel events alone do nothing and scroll on', async () => {
    const p = pane()
    for (let i = 0; i < 50; i++) expect(p.wheel()).toBe(false)
    await settle()
    expect(p.did).toEqual([])
    expect(p.view()).toBeNull()
  })

  it('the glide adds nothing to a short swipe', async () => {
    const p = pane()
    await fling(p.body, 60, 0)
    for (let i = 0; i < 50; i++) p.wheel()
    send('move', 300)
    await settle()
    expect(p.did).toEqual([])
  })

  it('a swipe and its glide are kept from the page; the scroll after a pause or a new touch is not', async () => {
    const p = pane()
    expect(p.options.wheel).toEqual({ capture: true, passive: false })
    await drag(p.body, 200, 0)
    expect(p.wheel()).toBe(true)
    await lift()
    expect(p.wheel()).toBe(true)
    now += 300
    expect(p.wheel()).toBe(false)
    await fling(p.body, 200, 0)
    send('down')
    expect(p.wheel()).toBe(false)
  })
})

describe('where the content can still scroll', () => {
  it('a sideways swipe needs both the box and the file at that edge when the fingers come down', async () => {
    const p = pane()
    const code = box({ scrollWidth: 500, scrollLeft: 200, parentElement: p.body })
    await drag(code, 200, 0)
    code.scrollLeft = 0
    await lift()
    expect(p.did).toEqual([])
    await fling(code, -200, 0)
    expect(p.did).toEqual([])
    await fling(code, 200, 0)
    expect(p.did).toEqual(['back'])
    code.scrollLeft = 400
    await fling(code, -200, 0)
    expect(p.did).toEqual(['back', 'forward'])
    p.body.scrollWidth = 500
    await fling(code, -200, 0)
    expect(p.did).toEqual(['back', 'forward'])
  })

  it('text cut off by an ellipsis is no scroller', async () => {
    const p = pane()
    await fling(box({ scrollWidth: 500, overflowX: 'hidden', parentElement: p.body }), -200, 0)
    expect(p.did).toEqual(['forward'])
  })

  it('a picture is never closed, as it zooms; one zoomed past the pane is not swiped away', async () => {
    const p = pane()
    const fits = box({ className: 'media zoomable', parentElement: p.body })
    await fling(fits, 0, 200)
    await fling(box({ className: 'media zoomable pannable', parentElement: p.body }), 200, 0)
    expect(p.did).toEqual([])
    await fling(fits, 200, 0)
    expect(p.did).toEqual(['back'])
  })

  it('nothing happens over a PDF frame, another pane or a pane that is gone', async () => {
    const p = pane()
    await fling(box({ tagName: 'IFRAME', parentElement: p.body }), 200, 0)
    await fling(box({ tagName: 'IFRAME', className: 'web-frame' }), 200, 0)
    p.detach()
    await fling(p.body, 200, 0)
    expect(p.did).toEqual([])
    expect(host.dropped).toHaveLength(3)
  })
})

describe('a pull down', () => {
  it('closes on release from 100 px', async () => {
    const p = pane()
    await fling(p.body, 0, 99)
    expect(p.did).toEqual([])
    await drag(p.body, 0, 100)
    expect(p.did).toEqual([])
    await lift()
    expect(p.did).toEqual(['close'])
  })

  it('only from the very top, of the file and of a box in it', async () => {
    const p = pane({ scrollTop: 1 })
    await drag(p.body, 0, 200)
    p.body.scrollTop = 0
    await lift()
    await fling(box({ scrollTop: 5, parentElement: p.body }), 0, 200)
    expect(p.did).toEqual([])
  })

  it('only when nothing has scrolled for 400 ms as the fingers come down', async () => {
    const p = pane()
    expect(p.options.scroll).toEqual({ capture: true })
    p.scrolled()
    now += 383 // and 16 to the touch
    await fling(p.body, 0, 200)
    expect(p.did).toEqual([])
    p.scrolled()
    now += 384
    await fling(p.body, 0, 200)
    expect(p.did).toEqual(['close'])
  })

  it('does nothing in a pane with nothing to close', async () => {
    const p = pane()
    p.state.closes = false
    await drag(p.body, 0, 200)
    expect(p.view()).toBeNull()
    await lift()
    expect(p.did).toEqual([])
  })
})

describe('what is drawn', () => {
  it('names the file, solid from 100 px, and goes away on release', async () => {
    const p = pane()
    await drag(p.body, 60, 0)
    expect(p.view()).toEqual({ kind: 'back', name: 'old.md', ready: false })
    send('move', 40)
    expect(p.view()).toEqual({ kind: 'back', name: 'old.md', ready: true })
    await lift()
    expect(p.view()).toBeNull()
    await drag(p.body, -60, 0)
    expect(p.view()).toEqual({ kind: 'forward', name: 'new.md', ready: false })
  })

  it('is nothing when there is nowhere to go', async () => {
    const p = pane()
    p.state.near = {}
    await drag(p.body, 200, 0)
    expect(p.view()).toBeNull()
    await lift()
    expect(p.did).toEqual([])
  })

  it('follows a pull up to 48 px', async () => {
    const p = pane()
    await drag(p.body, 0, 30)
    expect(p.view()).toEqual({ kind: 'close', pull: 30, ready: false })
    send('move', 0, 60)
    expect(p.view()).toEqual({ kind: 'close', pull: 48, ready: false })
    send('move', 0, 10)
    expect(p.view()).toEqual({ kind: 'close', pull: 48, ready: true })
  })
})

describe('in the Preview pane', () => {
  const ONE = '/a/one.md'
  const TWO = '/a/two.md'
  const THREE = '/a/three.md'
  let s: typeof import('./store')
  let notes: typeof import('./noteSaver')
  let p: ReturnType<typeof pane>
  const open = () => s.getApp().tabs.tabs.map((t) => t.path)
  beforeEach(async () => {
    s = await import('./store')
    notes = await import('./noteSaver')
    p = pane({}, (await import('./swipePanes')).viewerSwipes)
    await s.setRoot('/a')
    s.openFile(ONE, true)
    s.openFile(TWO, true)
    s.openDir('/a/docs')
    s.openFile(THREE, true)
  })
  const back = () => fling(p.body, 200, 0)
  const forward = () => fling(p.body, -200, 0)

  /** An unsaved edit in the note editor of `path`; `write` is the save. */
  function edit(path: string, write: () => Promise<number>) {
    const saver = new notes.NoteSaver(write, () => undefined, { text: '', mtime: 1, crlf: false })
    notes.trackSaver(path, saver)
    saver.edit('typed')
    return saver
  }

  it('goes through the files of the top bar\'s arrows, past folders, and stops at the ends', async () => {
    await back()
    expect(s.getApp().selected).toBe(TWO)
    await s.navigateHistory(-1)
    expect(s.getApp().selected).toBe(ONE)
    await back()
    expect(s.getApp().selected).toBe(ONE)
    await forward()
    await forward()
    expect(s.getApp().selected).toBe(THREE)
    await forward()
    expect(s.getApp().selected).toBe(THREE)
  })

  it('opens a closed file again and skips one that is gone, which the label does not name either', async () => {
    await s.closeFileTab(ONE)
    host.gone = [TWO]
    await drag(p.body, 60, 0)
    expect(p.view()).toMatchObject({ name: 'one.md' })
    send('move', 100)
    await lift()
    expect(s.getApp().selected).toBe(ONE)
    expect(open()).toContain(ONE)
  })

  it('closes the shown tab, and Reopen Closed Tab brings it back', async () => {
    await fling(p.body, 0, 200)
    expect(open()).toEqual([ONE, TWO])
    await (await import('./reopenTab')).reopenClosedTab()
    expect(open()).toEqual([ONE, TWO, THREE])
    expect(s.getApp().selected).toBe(THREE)
  })

  it.each([[true, [ONE, TWO]], [false, [ONE, TWO, THREE]]])('asks as Cmd-W does before it closes a note that cannot be saved (%s)', async (answer, left) => {
    host.answer = answer
    edit(THREE, async () => Promise.reject('CHANGED_ON_DISK'))
    await fling(p.body, 0, 200)
    expect(host.asked).toBe(1)
    expect(open()).toEqual(left)
  })

  it('saves a note before it goes back, and stays with a notice when it cannot', async () => {
    const saver = edit(THREE, async () => 2)
    await back()
    expect(saver.dirty).toBe(false)
    expect(s.getApp().selected).toBe(TWO)
    const stuck = edit(TWO, async () => Promise.reject('CHANGED_ON_DISK'))
    await back()
    expect(s.getApp().selected).toBe(TWO)
    expect(stuck.text).toBe('typed')
    expect(s.getApp().tabNotice).toContain('"two.md" could not be saved')
  })

  it('a split pane has its own list, of its one file: it closes, and never moves through the preview\'s', async () => {
    const { splitSwipes } = await import('./swipePanes')
    const closed = vi.fn()
    const split = pane({}, splitSwipes({ path: '/a/split.md', direction: 'below' }, closed))
    await drag(split.body, 200, 0)
    expect(split.view()).toBeNull()
    await lift()
    expect(s.getApp().selected).toBe(THREE)
    await fling(split.body, 0, 200)
    expect(closed).toHaveBeenCalledTimes(1)
    expect(open()).toEqual([ONE, TWO, THREE])
    const { takeClosed } = await import('./closedTabs')
    expect(takeClosed('/a')).toEqual({ kind: 'split', root: '/a', path: '/a/split.md', direction: 'below' })
  })
})
