import { beforeEach, describe, expect, it, vi } from 'vitest'

const prompt = vi.hoisted(() => ({ asked: 0 }))
vi.mock('./unsavedPrompt', () => ({ confirmUnsaved: async () => (prompt.asked++, true) }))
vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.stubGlobal('getComputedStyle', (el: FakeBox) => ({ overflowX: el.overflowX }))

interface FakeBox {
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
    scrollTop: 0, scrollLeft: 0, scrollWidth: 100, clientWidth: 100, overflowX: 'auto', className: '', parentElement: null, ...p,
    closest: (selector) => {
      const has = selector.split('.').filter(Boolean).every((c) => b.className.split(' ').includes(c))
      return has ? b : (b.parentElement?.closest(selector) ?? null)
    },
  }
  return b
}

let swipe: typeof import('./swipe')
let s: typeof import('./store')
let notes: typeof import('./noteSaver')
let now: number

beforeEach(async () => {
  vi.resetModules()
  prompt.asked = 0
  now = 10_000
  swipe = await import('./swipe')
  s = await import('./store')
  notes = await import('./noteSaver')
})

/** The preview's body with its wheel listener, and what the swipes asked for. */
function pane(over: Partial<FakeBox> = {}) {
  const did: string[] = []
  let send: (e: unknown) => void = () => undefined
  let options: unknown
  const body = Object.assign(box(over), {
    addEventListener: (_: string, fn: (e: unknown) => void, o: unknown) => {
      send = fn
      options = o
    },
    removeEventListener: () => undefined,
  })
  swipe.attachSwipes(body as never, { go: (dir) => did.push(dir < 0 ? 'back' : 'forward'), close: () => did.push('close') })
  /** One wheel event, 16 ms after the last; true when the swipe took it from the scroll. */
  const wheel = (deltaX: number, deltaY: number, target: FakeBox = body, extra: object = {}) => {
    now += 16
    let taken = false
    send({
      deltaX, deltaY, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, timeStamp: now, target,
      preventDefault: () => void (taken = true), stopPropagation: () => undefined, ...extra,
    })
    return taken
  }
  const run = (n: number, dx: number, dy: number, target?: FakeBox, extra?: object) => {
    for (let i = 0; i < n; i++) wheel(dx, dy, target, extra)
  }
  return { body, did, wheel, run, options: () => options }
}
const pause = (ms: number) => void (now += ms)

describe('a sideways swipe', () => {
  it('goes back to the left and forward to the right, once per gesture however long its inertia', () => {
    const p = pane()
    p.run(40, -20, 1)
    expect(p.did).toEqual(['back'])
    pause(300)
    p.run(40, 20, 1)
    expect(p.did).toEqual(['back', 'forward'])
  })

  it('needs some distance, and a slanted scroll is not one', () => {
    const p = pane()
    p.run(5, -20, 0)
    pause(300)
    p.run(40, -20, -15)
    expect(p.did).toEqual([])
  })

  it('leaves Shift-scroll and pinches alone', () => {
    const p = pane()
    p.run(40, -20, 0, undefined, { shiftKey: true })
    pause(300)
    p.run(40, -20, 0, undefined, { ctrlKey: true })
    expect(p.did).toEqual([])
  })

  it('takes the event before the content under it, and can stop the scroll', () => {
    const p = pane()
    expect(p.options()).toEqual({ capture: true, passive: false })
    expect(p.wheel(-20, 0)).toBe(true)
  })
})

describe('wide content', () => {
  it('scrolls, and navigates only with a new swipe from its edge', () => {
    const p = pane()
    const code = box({ scrollWidth: 500, scrollLeft: 200, parentElement: p.body })
    expect(p.wheel(-20, 0, code)).toBe(false)
    code.scrollLeft = 0
    p.run(40, -20, 0, code)
    expect(p.did).toEqual([])
    pause(300)
    p.run(40, 20, 0, code)
    expect(p.did).toEqual([])
    pause(300)
    p.run(40, -20, 0, code)
    expect(p.did).toEqual(['back'])
    pause(300)
    code.scrollLeft = 400
    p.run(40, 20, 0, code)
    expect(p.did).toEqual(['back', 'forward'])
  })

  it('counts the preview itself, but not text cut off by an ellipsis', () => {
    const wide = pane({ scrollWidth: 500 })
    wide.run(40, 20, 0)
    expect(wide.did).toEqual([])
    const p = pane()
    p.run(40, 20, 0, box({ scrollWidth: 500, overflowX: 'hidden', parentElement: p.body }))
    expect(p.did).toEqual(['forward'])
  })

  it('a picture zoomed past the pane stays, one that fits is swiped', () => {
    const p = pane()
    p.run(40, -20, 0, box({ className: 'media zoomable pannable', parentElement: p.body }))
    expect(p.did).toEqual([])
    pause(300)
    p.run(40, -20, 0, box({ className: 'media zoomable', parentElement: p.body }))
    expect(p.did).toEqual(['back'])
  })
})

describe('a swipe down', () => {
  it('closes once when it starts at the very top and is firm, and its inertia does not reach the next file', () => {
    const p = pane()
    p.run(20, 0, -30)
    expect(p.did).toEqual(['close'])
    expect(p.wheel(0, -20)).toBe(true)
    expect(p.wheel(0, 20)).toBe(false)
    p.run(40, 0, -30)
    expect(p.did).toEqual(['close'])
  })

  it('never closes when it starts below the top, even as it arrives there', () => {
    const p = pane({ scrollTop: 40 })
    p.wheel(0, -30)
    p.body.scrollTop = 0
    p.run(60, 0, -30)
    expect(p.did).toEqual([])
  })

  it('never closes while something inside the preview is scrolled down', () => {
    const p = pane()
    p.run(60, 0, -30, box({ scrollTop: 5, parentElement: p.body }))
    expect(p.did).toEqual([])
  })

  it('never closes right after scrolling: repeated flicks up to the top only scroll', () => {
    const p = pane({ scrollTop: 40 })
    p.run(10, 0, -30)
    p.body.scrollTop = 0
    for (let i = 0; i < 4; i++) {
      pause(350)
      p.run(20, 0, -30)
    }
    expect(p.did).toEqual([])
    pause(700)
    p.run(20, 0, -30)
    expect(p.did).toEqual(['close'])
  })

  it('never closes on a light flick, whose distance is mostly inertia', () => {
    const p = pane()
    let total = 0
    for (let d = 24; d > 0.5; d *= 0.95) {
      p.wheel(0, -d)
      total += d
    }
    expect(total).toBeGreaterThan(swipe.CLOSE_PX)
    expect(p.did).toEqual([])
  })

  it('never closes on a few notches of a mouse wheel, a scroll down or a pull that turns back', () => {
    const p = pane()
    p.run(5, 0, -120)
    pause(700)
    p.run(60, 0, 30)
    pause(700)
    p.run(5, 0, -30)
    p.wheel(0, 5)
    p.run(60, 0, -30)
    expect(p.did).toEqual([])
  })

  it('never closes a picture, where a vertical scroll zooms', () => {
    const p = pane()
    p.run(60, 0, -30, box({ className: 'media zoomable', parentElement: p.body }))
    expect(p.did).toEqual([])
  })
})

describe('what a swipe does to the open files', () => {
  const ONE = '/a/one.md'
  const TWO = '/a/two.md'
  const open = () => s.getApp().tabs.tabs.map((t) => t.path)
  beforeEach(async () => {
    await s.setRoot('/a')
    s.openFile(ONE, true)
    s.openDir('/a/docs')
    s.openFile(TWO, true)
  })

  /** An unsaved edit in the note editor of `path`; `write` is the save. */
  function edit(path: string, write: () => Promise<number>) {
    const saver = new notes.NoteSaver(write, () => undefined, { text: '', mtime: 1, crlf: false })
    notes.trackSaver(path, saver)
    saver.edit('typed')
    return saver
  }

  it('goes through the files viewed, past folders, and stops at the first and last file', async () => {
    await swipe.swipeActions.go(-1)
    expect(s.getApp().selected).toBe(ONE)
    const at = s.getApp().history
    await swipe.swipeActions.go(-1)
    expect(s.getApp().selected).toBe(ONE)
    expect(s.getApp().history).toBe(at)
    await swipe.swipeActions.go(1)
    expect(s.getApp().selected).toBe(TWO)
    await swipe.swipeActions.go(1)
    expect(s.getApp().selected).toBe(TWO)
  })

  it('closes the shown file only', async () => {
    await swipe.swipeActions.close()
    expect(open()).toEqual([ONE])
  })

  it.each(['close', 'go'] as const)('%s saves an unsaved note before it leaves it', async (act) => {
    let shownAtSave: string | null = null
    const saver = edit(TWO, async () => {
      shownAtSave = s.getApp().selected
      return 2
    })
    await swipe.swipeActions[act](-1)
    expect(shownAtSave).toBe(TWO)
    expect(saver.dirty).toBe(false)
    expect(s.getApp().selected).toBe(ONE)
  })

  it.each(['close', 'go'] as const)('%s leaves a note that cannot be saved open, with its text and a notice', async (act) => {
    const saver = edit(TWO, async () => Promise.reject('CHANGED_ON_DISK'))
    await swipe.swipeActions[act](-1)
    expect(s.getApp().selected).toBe(TWO)
    expect(open()).toEqual([ONE, TWO])
    expect(saver.text).toBe('typed')
    expect(s.getApp().tabNotice).toContain('"two.md" could not be saved')
    expect(prompt.asked).toBe(0)
  })
})
