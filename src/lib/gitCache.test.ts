import { beforeEach, describe, expect, it } from 'vitest'
import type { Compare, GitInfo } from './api'
import { RepoCache } from './gitCache'

const info = (label: string) => ({ is_repo: true, head_label: label }) as GitInfo
const changes = (n: number) =>
  ({ base_sha: 'b', compare_sha: null, files: Array.from({ length: n }, (_, i) => ({ path: `f${i}` })), added: 0, deleted: 0 }) as unknown as Compare

let cache: RepoCache
beforeEach(() => {
  cache = new RepoCache()
})

describe('RepoCache', () => {
  it('misses for a repo never read, hits for one that was', () => {
    expect(cache.get('/r/a')).toBeUndefined()
    cache.putInfo('/r/a', info('main'), 'fp1')
    expect(cache.get('/r/a')?.info?.head_label).toBe('main')
    expect(cache.get('/r/a')?.fp).toBe('fp1')
  })

  it('keeps each repo own info, changes and status when switching between them', () => {
    cache.putInfo('/r/a', info('main'), 'fa')
    cache.putInfo('/r/b', info('dev'), 'fb')
    cache.putChanges('/r/a', 'k1', changes(2))
    cache.putStatus('/r/b', { '/r/b/x': 'new' })
    expect(cache.get('/r/a')?.changes?.files).toHaveLength(2)
    expect(cache.get('/r/a')?.status).toBeNull()
    expect(cache.get('/r/b')?.status).toEqual({ '/r/b/x': 'new' })
    expect(cache.get('/r/b')?.info?.head_label).toBe('dev')
  })

  it('a new read starts clean and a later change marks it dirty again', () => {
    cache.putInfo('/r/a', info('main'), 'f')
    cache.beginChanges('/r/a')
    cache.beginStatus('/r/a')
    cache.putChanges('/r/a', 'k', changes(1))
    cache.putStatus('/r/a', {})
    expect(cache.peek('/r/a')?.changesDirty).toBe(false)
    expect(cache.peek('/r/a')?.statusDirty).toBe(false)
    cache.noteChanges(['/r/a/src/x.ts'])
    expect(cache.peek('/r/a')?.changesDirty).toBe(true)
    expect(cache.peek('/r/a')?.statusDirty).toBe(true)
    expect(cache.peek('/r/a')?.fp).toBe('f')
  })

  it('a change inside .git also drops the fingerprint, and only for the repo it is in', () => {
    cache.putInfo('/r/a', info('main'), 'fa')
    cache.putInfo('/r/b', info('main'), 'fb')
    cache.beginChanges('/r/b')
    cache.noteChanges(['/r/a/.git/refs/heads/main'])
    expect(cache.peek('/r/a')?.fp).toBeNull()
    expect(cache.peek('/r/b')?.fp).toBe('fb')
    expect(cache.peek('/r/b')?.changesDirty).toBe(false)
  })

  it('does not confuse a repo with a sibling that shares its name prefix', () => {
    cache.putInfo('/r/a', info('main'), 'fa')
    cache.beginChanges('/r/a')
    cache.noteChanges(['/r/ab/x'])
    expect(cache.peek('/r/a')?.changesDirty).toBe(false)
  })

  it('a full watcher batch may hide changes, so it dirties every repo', () => {
    cache.putInfo('/r/a', info('main'), 'fa')
    cache.beginChanges('/r/a')
    cache.noteChanges(Array.from({ length: 500 }, (_, i) => `/elsewhere/${i}`))
    expect(cache.peek('/r/a')?.changesDirty).toBe(true)
    expect(cache.peek('/r/a')?.fp).toBeNull()
  })

  it('markStale invalidates a fingerprint mismatch', () => {
    cache.putInfo('/r/a', info('main'), 'fa')
    cache.markStale('/r/a')
    expect(cache.peek('/r/a')?.fp).toBeNull()
    expect(cache.peek('/r/a')?.changesDirty).toBe(true)
  })

  it('evicts the least recently shown repo past eight', () => {
    for (let i = 0; i < 8; i++) cache.putInfo(`/r/${i}`, info('m'), 'f')
    cache.get('/r/0')
    cache.putInfo('/r/8', info('m'), 'f')
    expect(cache.repos()).not.toContain('/r/1')
    expect(cache.repos()).toContain('/r/0')
    expect(cache.repos()).toHaveLength(8)
  })

  it('does not keep a change list or status map past the row cap', () => {
    cache.putInfo('/r/a', info('main'), 'f')
    cache.putChanges('/r/a', 'k', changes(5_001))
    cache.putStatus('/r/a', Object.fromEntries(Array.from({ length: 5_001 }, (_, i) => [`/r/a/${i}`, 'new'])))
    expect(cache.peek('/r/a')?.changes).toBeNull()
    expect(cache.peek('/r/a')?.changesKey).toBeNull()
    expect(cache.peek('/r/a')?.status).toBeNull()
    expect(cache.peek('/r/a')?.info).not.toBeNull()
  })
})
