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
    const a = loadApp({
      root: 5, recents: 'x', pinsByRoot: null, history: null, expanded: [1, '/a'], respectIgnore: 'no',
      viewsByRoot: [], cursor: 3, activePane: {}, panes: 'bad',
    })
    expect(a).toEqual({
      root: null, recents: [], selected: null, respectIgnore: true, expanded: ['/a'],
      pinsByRoot: {}, viewsByRoot: {}, cursor: null, activePane: 'tree', panes: {},
    })
  })

  it('keeps valid pins and root views and drops bad entries', () => {
    const a = loadApp({
      root: '/r',
      pinsByRoot: { '/r': ['/r/a', 7], '/s': 'bad' },
      viewsByRoot: { '/r': { selected: '/r/a', expanded: ['/r/d', null] }, '/s': 'bad', '/t': { selected: 1 } },
    })
    expect(a.pinsByRoot).toEqual({ '/r': ['/r/a'] })
    expect(a.viewsByRoot).toEqual({ '/r': { selected: '/r/a', expanded: ['/r/d'] }, '/t': { selected: null, expanded: [] } })
  })

  it('starts every pane with an empty history and does not load the saved one', () => {
    const a = loadApp({
      history: { entries: ['/r/a'], index: 0 },
      activePane: 'tree:2',
      panes: { tree: { root: '/r', recents: ['/r', 4], cursor: '/r/a', expanded: ['/r/d'], history: { entries: [1], index: 'x' } } },
    })
    expect(a).not.toHaveProperty('history')
    expect(a.activePane).toBe('tree:2')
    expect(a.panes).toEqual({ tree: { root: '/r', recents: ['/r'], cursor: '/r/a', expanded: ['/r/d'], history: { entries: [], index: -1 } } })
  })

  it('drops stored panes that are not files panes or are the active pane', () => {
    const view = { root: '/r', recents: [], cursor: null, expanded: [] }
    const a = loadApp({ activePane: 'recent', panes: { tree: view, 'tree:3': view, recent: view, 'tree:x': view, 'tree:4': null } })
    expect(a.activePane).toBe('tree')
    expect(Object.keys(a.panes)).toEqual(['tree:3'])
  })
})
