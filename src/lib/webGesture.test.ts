import { describe, expect, it } from 'vitest'
import { gestureDirection, MIN_DRAG, paneGesture } from './webGesture'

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
