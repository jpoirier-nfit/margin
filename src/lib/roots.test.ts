import { describe, expect, it } from 'vitest'
import { MAX_RECENT_ROOTS, viewFor, withRecentRoot, withoutRecentRoot } from './roots'

describe('recent roots', () => {
  it('puts the newest root first and drops its earlier entry', () => {
    expect(withRecentRoot(['/a', '/b', '/c'], '/b')).toEqual(['/b', '/a', '/c'])
  })

  it('caps the list at eight, dropping the oldest', () => {
    const nine = Array.from({ length: 9 }, (_, i) => `/r${i}`)
    const out = withRecentRoot(nine, '/new')
    expect(out).toHaveLength(MAX_RECENT_ROOTS)
    expect(out[0]).toBe('/new')
    expect(out).not.toContain('/r7')
  })

  it('removes one entry and ignores an unknown one', () => {
    expect(withoutRecentRoot(['/a', '/b'], '/a')).toEqual(['/b'])
    expect(withoutRecentRoot(['/a'], '/x')).toEqual(['/a'])
  })

  it('remembers the view per root and starts empty for a new one', () => {
    const all = { '/a': { selected: '/a/f', expanded: ['/a/d'] } }
    expect(viewFor(all, '/a')).toEqual({ selected: '/a/f', expanded: ['/a/d'] })
    expect(viewFor(all, '/b')).toEqual({ selected: null, expanded: [] })
  })
})
