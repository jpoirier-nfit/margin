import { describe, expect, it } from 'vitest'
import { canBack, canForward, current, emptyHistory, HISTORY_CAP, step, visit } from './history'

const visitAll = (paths: string[]) => paths.reduce(visit, emptyHistory)

describe('history', () => {
  it('starts empty with nowhere to go', () => {
    expect(current(emptyHistory)).toBeNull()
    expect(canBack(emptyHistory)).toBe(false)
    expect(canForward(emptyHistory)).toBe(false)
  })

  it('records visits and moves back and forward', () => {
    const h = visitAll(['a', 'b', 'c'])
    expect(current(h)).toBe('c')
    const back = step(h, -1)
    expect(current(back)).toBe('b')
    expect(canForward(back)).toBe(true)
    expect(current(step(back, 1))).toBe('c')
  })

  it('does not record a repeat of the current entry', () => {
    const h = visitAll(['a', 'b', 'b'])
    expect(h.entries).toEqual(['a', 'b'])
  })

  it('stepping does not add entries', () => {
    const h = step(visitAll(['a', 'b', 'c']), -1)
    expect(h.entries).toEqual(['a', 'b', 'c'])
  })

  it('drops forward entries when visiting after going back', () => {
    const h = visit(step(visitAll(['a', 'b', 'c']), -1), 'x')
    expect(h.entries).toEqual(['a', 'b', 'x'])
    expect(canForward(h)).toBe(false)
  })

  it('stays put at either end', () => {
    const h = visitAll(['a', 'b'])
    expect(step(h, 1)).toBe(h)
    expect(step(step(h, -1), -1).index).toBe(0)
  })

  it('caps the list at the oldest end', () => {
    const paths = Array.from({ length: HISTORY_CAP + 5 }, (_, i) => `p${i}`)
    const h = visitAll(paths)
    expect(h.entries).toHaveLength(HISTORY_CAP)
    expect(h.entries[0]).toBe('p5')
    expect(current(h)).toBe(`p${HISTORY_CAP + 4}`)
  })
})
