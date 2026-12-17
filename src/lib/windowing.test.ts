import { describe, expect, it } from 'vitest'
import { visibleRange } from './windowing'

describe('visibleRange', () => {
  it('covers the viewport plus overscan at the top', () => {
    expect(visibleRange(0, 240, 24, 1000, 5)).toEqual({ start: 0, end: 15 })
  })

  it('moves with the scroll position', () => {
    expect(visibleRange(2400, 240, 24, 1000, 5)).toEqual({ start: 95, end: 115 })
  })

  it('never goes past the end of a short list', () => {
    expect(visibleRange(0, 2400, 24, 7, 5)).toEqual({ start: 0, end: 7 })
    expect(visibleRange(9999, 240, 24, 7, 5)).toEqual({ start: 7, end: 7 })
  })

  it('renders nothing for an empty list', () => {
    expect(visibleRange(0, 240, 24, 0)).toEqual({ start: 0, end: 0 })
  })
})
