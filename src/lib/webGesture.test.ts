import { describe, expect, it } from 'vitest'
import { gestureDirection, MAX_TRAIL, MIN_DRAG, paneGesture, trailStep, type Point } from './webGesture'

describe('the trail of a mouse gesture', () => {
  const box = { left: 100, top: 40 }
  const at = (x: number, y: number, pane = 'web:1') => ({ pane, at: { x, y } })

  it('grows with each point, placed in the pane', () => {
    const one = trailStep([], at(150, 60), 'web:1', box)
    expect(one).toEqual([{ x: 50, y: 20 }])
    expect(trailStep(one, at(130, 65), 'web:1', box)).toEqual([{ x: 50, y: 20 }, { x: 30, y: 25 }])
  })

  it('goes away when the gesture ends', () => {
    expect(trailStep([{ x: 1, y: 1 }], { pane: 'web:1', at: null }, 'web:1', box)).toEqual([])
  })

  it("ignores another pane's gesture", () => {
    const trail = [{ x: 1, y: 1 }]
    expect(trailStep(trail, at(150, 60, 'web:2'), 'web:1', box)).toBe(trail)
    expect(trailStep(trail, { pane: 'web:2', at: null }, 'web:1', box)).toBe(trail)
  })

  it('drops its oldest points when it gets long', () => {
    let trail: Point[] = []
    for (let i = 0; i <= MAX_TRAIL; i++) trail = trailStep(trail, at(100 + i, 40), 'web:1', box)
    expect(trail).toHaveLength(MAX_TRAIL)
    expect(trail[0]).toEqual({ x: 1, y: 0 })
  })
})

describe('web pane mouse gestures', () => {
  it.each([
    ['left', -120, 0, 'back'],
    ['right', 120, 0, 'forward'],
    ['just long enough', -MIN_DRAG, 0, 'back'],
    ['too short', MIN_DRAG - 1, 0, null],
    ['a little slanted', 120, 60, 'forward'],
    ['too slanted', -120, 61, null],
    ['down', 0, 200, null],
    ['not a number', NaN, 0, null],
  ] as const)('%s (%d, %d) is %s', (_, dx, dy, want) => {
    expect(gestureDirection(dx, dy)).toBe(want)
  })

  it('moves only the pane it was made in, and only while the setting is on', () => {
    const e = { pane: 'web:1', dx: -100, dy: 0 }
    expect(paneGesture(e, 'web:1', true)).toBe('back')
    expect(paneGesture(e, 'web:2', true)).toBeNull()
    expect(paneGesture(e, 'web:1', false)).toBeNull()
  })
})
