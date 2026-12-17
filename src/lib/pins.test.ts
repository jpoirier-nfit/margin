import { describe, expect, it } from 'vitest'
import { nthPin, pinsFor, toggled, withPin, withoutPin } from './pins'

describe('pins', () => {
  it('adds a pin once and keeps order', () => {
    expect(withPin(withPin(['a'], 'b'), 'b')).toEqual(['a', 'b'])
  })

  it('removes a pin', () => {
    expect(withoutPin(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('toggles on and off', () => {
    expect(toggled([], 'a')).toEqual(['a'])
    expect(toggled(['a'], 'a')).toEqual([])
  })

  it('keeps pins separate per root', () => {
    const all = { '/r1': ['a'], '/r2': ['b'] }
    expect(pinsFor(all, '/r1')).toEqual(['a'])
    expect(pinsFor(all, '/r3')).toEqual([])
    expect(pinsFor(all, null)).toEqual([])
  })

  it('maps 1-based shortcuts to pins', () => {
    expect(nthPin(['a', 'b'], 1)).toBe('a')
    expect(nthPin(['a', 'b'], 2)).toBe('b')
    expect(nthPin(['a', 'b'], 3)).toBeNull()
  })
})
