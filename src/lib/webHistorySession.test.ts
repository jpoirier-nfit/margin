import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paneGesture } from './webGesture'

const A = 'web:1'
const B = 'web:2'

/** A stand-in for the window's session history: views that change only the `#` part add entries and load nothing. */
class Session {
  entries: string[]
  at: number
  constructor(before: number, readonly cap = 100) {
    this.entries = [...Array.from({ length: before }, (_, i) => `old${i}`), 'home']
    this.at = before
  }
  get length() {
    return this.entries.length
  }
  get shown() {
    return this.entries[this.at]
  }
  visit(view: string) {
    this.entries = [...this.entries.slice(0, this.at + 1), view].slice(-this.cap)
    this.at = this.entries.length - 1
  }
  back() {
    this.at = Math.max(this.at - 1, 0)
  }
  forward() {
    this.at = Math.min(this.at + 1, this.length - 1)
  }
}

type Mod = typeof import('./webHistory')
let m: Mod
let s: Session

async function start(session: Session) {
  s = session
  vi.stubGlobal('history', s)
  vi.resetModules()
  m = await import('./webHistory')
  m.noteFrameShown(A)
}

/** Clicks one of the page's own menu entries, then takes the pointer off the page. */
function menu(view: string) {
  m.notePointer(A, true)
  s.visit(view)
  m.notePointer(A, false)
}

/** Presses a pane button, which does nothing while it is disabled. */
function press(to: 'back' | 'forward') {
  if (m.paneCan(A)[to]) m.goInPane(A, to)
  return s.shown
}

/** A right-button drag over the page, as `web_gesture.rs` reports it. */
function drag(dx: number) {
  const to = paneGesture({ pane: A, dx, dy: 0 }, A, true)
  if (to) m.goInPane(A, to)
  return s.shown
}

afterEach(() => vi.unstubAllGlobals())

describe('views that change only the # part of the address', () => {
  beforeEach(() => start(new Session(0)))

  it('the buttons go back and forward through them', () => {
    menu('#heartbeat')
    menu('#tasks')
    expect([press('back'), press('back'), press('forward'), press('forward')]).toEqual(['#heartbeat', 'home', '#heartbeat', '#tasks'])
  })

  it('the buttons work for a view opened after Back', () => {
    menu('#heartbeat')
    expect(press('back')).toBe('home')
    menu('#tasks')
    expect(press('back')).toBe('home')
    expect(press('forward')).toBe('#tasks')
  })

  it('the buttons reach every earlier view after Back and a new view, again and again', () => {
    menu('#a')
    menu('#b')
    for (const view of ['#c', '#d', '#e']) {
      expect(press('back')).toBe('#a')
      menu(view)
    }
    expect([press('back'), press('back')]).toEqual(['#a', 'home'])
    expect([press('forward'), press('forward')]).toEqual(['#a', '#e'])
  })

  it('moving the pointer over the page without a click loses nothing', () => {
    menu('#a')
    menu('#b')
    press('back')
    m.notePointer(A, true)
    m.notePointer(A, false)
    expect(press('back')).toBe('home')
    expect([press('forward'), press('forward')]).toEqual(['#a', '#b'])
  })

  it('the gestures go back and forward, for a view opened after Back too', () => {
    m.notePointer(A, true)
    s.visit('#a')
    expect(drag(-120)).toBe('home')
    s.visit('#b')
    expect(drag(-120)).toBe('home')
    expect(drag(120)).toBe('#b')
  })
})

describe('what Margin cannot see happen', () => {
  it('a view opened after Back and Reload can be gone back from', async () => {
    await start(new Session(0))
    menu('#a')
    press('back')
    m.noteFrameGone(A)
    m.noteFrameShown(A)
    menu('#b')
    expect(press('back')).toBe('home')
  })

  it('a view counts when the pointer left the page unseen, or the page moved after it left', async () => {
    await start(new Session(0))
    m.notePointer(A, true)
    s.visit('#a')
    m.notePointer(A, true)
    m.notePointer(A, false)
    expect(press('back')).toBe('home')
    s.visit('#b')
    s.visit('#c')
    m.notePointer(A, true)
    m.notePointer(A, false)
    expect(press('back')).toBe('#b')
  })

  it('works on when the session history is full and its length no longer changes', async () => {
    await start(new Session(99))
    menu('#a')
    menu('#b')
    expect([press('back'), press('back'), press('forward')]).toEqual(['#a', 'home', '#a'])
  })

  it("still never steps over another pane's entry", async () => {
    await start(new Session(0))
    m.noteFrameShown(B)
    menu('#a')
    m.notePointer(B, true)
    s.visit('b1')
    m.notePointer(B, false)
    m.notePointer(A, true)
    m.notePointer(A, false)
    expect(press('back')).toBe('b1')
    m.goInPane(B, 'back')
    expect(press('forward')).toBe('#a')
    m.notePointer(A, true)
    m.notePointer(A, false)
    expect(press('forward')).toBe('#a')
    expect(press('back')).toBe('home')
  })
})
