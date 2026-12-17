import { describe, expect, it, vi } from 'vitest'
import { Lru } from './lru'
import { anchorFor, isWatched, isWithin, lookupRepo, movesRepoBoundary, repoName } from './repoSelect'

describe('anchorFor', () => {
  it('uses the selection when it is inside the root', () => {
    expect(anchorFor('/dev', '/dev/a/b/f.ts')).toBe('/dev/a/b/f.ts')
    expect(anchorFor('/dev', '/dev')).toBe('/dev')
  })

  it('falls back to the root with no selection or one outside it', () => {
    expect(anchorFor('/dev', null)).toBe('/dev')
    expect(anchorFor('/dev', '/devious/x')).toBe('/dev')
    expect(anchorFor('/dev', '/other/x')).toBe('/dev')
  })

  it('has no anchor without a root', () => {
    expect(anchorFor(null, '/dev/x')).toBeNull()
  })
})

describe('paths', () => {
  it('isWithin matches whole path segments', () => {
    expect(isWithin('/a/b', '/a/b/c')).toBe(true)
    expect(isWithin('/a/b', '/a/bc')).toBe(false)
    expect(isWithin('/', '/a')).toBe(true)
  })

  it('names a repo by its last segment', () => {
    expect(repoName('/dev/nfl/margin')).toBe('margin')
  })

  it('only a .git entry itself moves a repo boundary', () => {
    expect(movesRepoBoundary(['/r/a/.git'])).toBe(true)
    expect(movesRepoBoundary(['/r/a/.git/HEAD', '/r/a/.gitignore', '/r/a/src/x.ts'])).toBe(false)
  })

  it('a repo is watched only when it sits inside the root', () => {
    expect(isWatched('/dev/a', '/dev')).toBe(true)
    expect(isWatched('/dev', '/dev/a')).toBe(false)
    expect(isWatched('/dev/a', null)).toBe(false)
  })
})

describe('lookupRepo', () => {
  it('asks once per anchor and remembers both a repo and a non-repo', async () => {
    const cache = new Lru<string | null>(10)
    const find = vi.fn(async (p: string) => (p.startsWith('/dev/a') ? '/dev/a' : null))
    expect(await lookupRepo('/dev/a/x.ts', find, cache)).toBe('/dev/a')
    expect(await lookupRepo('/dev/a/x.ts', find, cache)).toBe('/dev/a')
    expect(await lookupRepo('/dev/plain', find, cache)).toBeNull()
    expect(await lookupRepo('/dev/plain', find, cache)).toBeNull()
    expect(find).toHaveBeenCalledTimes(2)
  })

  it('treats a failed lookup as no repo', async () => {
    const cache = new Lru<string | null>(10)
    expect(await lookupRepo('/x', () => Promise.reject(new Error('gone')), cache)).toBeNull()
  })

  it('looks again after the cache is cleared', async () => {
    const cache = new Lru<string | null>(10)
    const find = vi.fn(async () => '/dev/a')
    await lookupRepo('/dev/a', find, cache)
    cache.clear()
    await lookupRepo('/dev/a', find, cache)
    expect(find).toHaveBeenCalledTimes(2)
  })
})
