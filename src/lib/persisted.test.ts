import { describe, expect, it } from 'vitest'
import { loadApp, loadGit, readJson, saveGit } from './persisted'

describe('readJson', () => {
  it.each([null, '', 'not json', '[1,2]', 'null', '42', '"s"'])('%j gives an empty object', (raw) => {
    expect(readJson(raw)).toEqual({})
  })
})

describe('loadGit', () => {
  it('starts with auto-sync off, even when an older build saved autoSync: true', () => {
    expect(loadGit({}).autoSync).toBe(false)
    expect(loadGit({ autoSync: true }).autoSync).toBe(false)
    expect(loadGit({ autoSyncOptIn: true }).autoSync).toBe(true)
  })

  it('round-trips through saveGit', () => {
    const s = loadGit({ autoSyncOptIn: true, syncMinutes: 15, sideBySide: true })
    expect(loadGit(saveGit(s))).toEqual(s)
  })

  it.each([0, -1, 2, '5', null, 1e9])('an unsupported interval %j falls back to 5 minutes', (m) => {
    expect(loadGit({ syncMinutes: m }).syncMinutes).toBe(5)
  })

  it('drops malformed selections and reviewed entries instead of crashing later', () => {
    const g = loadGit({
      selections: {
        '/ok': { base: { kind: 'rev', value: 'main' }, compare: { kind: 'worktree' }, mode: 'since_fork' },
        '/bad-mode': { base: { kind: 'rev', value: 'main' }, compare: { kind: 'worktree' }, mode: 'x' },
        '/no-value': { base: { kind: 'rev' }, compare: { kind: 'worktree' }, mode: 'direct' },
        '/null': null,
      },
      reviewed: { '/a': 'abc', '/b': 3 },
    })
    expect(Object.keys(g.selections)).toEqual(['/ok'])
    expect(g.reviewed).toEqual({ '/a': 'abc' })
    expect(loadGit({ selections: null, reviewed: [] })).toMatchObject({ selections: {}, reviewed: {} })
  })
})

describe('loadApp', () => {
  it('survives null and wrongly typed fields', () => {
    const a = loadApp({ root: 5, recents: 'x', pinsByRoot: null, history: null, expanded: [1, '/a'], respectIgnore: 'no' })
    expect(a).toEqual({
      root: null, recents: [], selected: null, respectIgnore: true, expanded: ['/a'],
      pinsByRoot: {}, history: { entries: [], index: -1 },
    })
  })

  it('keeps valid pins and clamps a history index', () => {
    const a = loadApp({ root: '/r', pinsByRoot: { '/r': ['/r/a', 7], '/s': 'bad' }, history: { entries: ['/r/a'], index: 9 } })
    expect(a.pinsByRoot).toEqual({ '/r': ['/r/a'] })
    expect(a.history).toEqual({ entries: ['/r/a'], index: 0 })
  })
})
