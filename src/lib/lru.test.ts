import { describe, expect, it } from 'vitest'
import { Lru } from './lru'

describe('Lru', () => {
  it('evicts the least recently used entry past the cap', () => {
    const c = new Lru<number>(2)
    c.set('a', 1)
    c.set('b', 2)
    c.get('a')
    c.set('c', 3)
    expect(c.keys()).toEqual(['a', 'c'])
    expect(c.get('b')).toBeUndefined()
  })

  it('peek does not refresh and set replaces in place', () => {
    const c = new Lru<number>(2)
    c.set('a', 1)
    c.set('b', 2)
    c.peek('a')
    c.set('c', 3)
    expect(c.keys()).toEqual(['b', 'c'])
    c.set('b', 9)
    expect(c.peek('b')).toBe(9)
    expect(c.size).toBe(2)
  })

  it('keeps a stored null distinct from a miss', () => {
    const c = new Lru<string | null>(2)
    c.set('a', null)
    expect(c.get('a')).toBeNull()
    expect(c.get('z')).toBeUndefined()
  })
})
