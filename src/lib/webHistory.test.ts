import { afterEach, describe, expect, it, vi } from 'vitest'
import { canGo, frameLoaded, goInPane, MOVE_MS, noteFrameGone, noteFrameLoaded, releaseFrame, startHistory, stepHistory, syncHistory, type WebHistory } from './webHistory'

const A = 'web:1'
const B = 'web:2'
const can = (h: WebHistory, pane: string) => [canGo(h, pane, 'back'), canGo(h, pane, 'forward')]

describe('web pane history', () => {
  it('starts with nowhere to go', () => {
    expect(can(startHistory(1), A)).toEqual([false, false])
    expect(can(startHistory(7), A)).toEqual([false, false])
  })

  it('goes back over a followed link, then forward', () => {
    let h = frameLoaded(startHistory(1), A, 2, 0)
    expect(can(h, A)).toEqual([true, false])
    h = frameLoaded(stepHistory(h, A, 'back', 0), A, 2, 10)
    expect(can(h, A)).toEqual([false, true])
    h = frameLoaded(stepHistory(h, A, 'forward', 20), A, 2, 30)
    expect(can(h, A)).toEqual([true, false])
  })

  it('a link followed after Back drops the forward entry', () => {
    let h = frameLoaded(startHistory(1), A, 2, 0)
    h = frameLoaded(stepHistory(h, A, 'back', 0), A, 2, 10)
    expect(can(frameLoaded(h, A, 2, 20), A)).toEqual([true, false])
  })

  it('a step that loads nothing does not swallow a later link', () => {
    let h = stepHistory(syncHistory(startHistory(1), A, 2), A, 'back', 0)
    h = frameLoaded(h, A, 2, MOVE_MS + 1)
    expect(can(h, A)).toEqual([true, false])
  })

  it('a page reloading itself adds nothing', () => {
    expect(can(frameLoaded(startHistory(1), A, 1, 0), A)).toEqual([false, false])
  })

  it('counts entries a page added without a load', () => {
    const h = syncHistory(startHistory(1), A, 3)
    expect(can(stepHistory(h, A, 'back', 0), A)).toEqual([true, true])
  })

  it("never steps over another pane's entry, or one nobody owns", () => {
    const h = frameLoaded(frameLoaded(startHistory(1), A, 2, 0), B, 3, 0)
    expect(can(h, A)).toEqual([false, false])
    expect(can(h, B)).toEqual([true, false])
    expect(can(stepHistory(h, B, 'back', 0), A)).toEqual([true, false])
    expect(can(syncHistory(h, null, 4), B)).toEqual([false, false])
  })

  it('a removed frame has no history left', () => {
    expect(can(releaseFrame(frameLoaded(startHistory(1), A, 2, 0), A), A)).toEqual([false, false])
  })
})

describe('goInPane', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('moves the session history only when the pane has somewhere to go', () => {
    const h = { length: 1, back: vi.fn(), forward: vi.fn() }
    vi.stubGlobal('history', h)
    expect(goInPane(A, 'back')).toBe(false)
    h.length = 2
    noteFrameLoaded(A)
    expect(goInPane(B, 'back')).toBe(false)
    expect(h.back).not.toHaveBeenCalled()
    expect(goInPane(A, 'back')).toBe(true)
    expect(goInPane(A, 'back')).toBe(false)
    expect(h.back).toHaveBeenCalledOnce()
    expect(goInPane(A, 'forward')).toBe(true)
    expect(h.forward).toHaveBeenCalledOnce()
    noteFrameGone(A)
    expect(goInPane(A, 'back')).toBe(false)
  })
})
