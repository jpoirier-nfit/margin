import { describe, expect, it } from 'vitest'
import { loadApp, loadGit, readJson, saveGit, savedTabs } from './persisted'
import { MAX_TABS } from './tabs'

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
      pinsByRoot: {}, viewsByRoot: {}, tabsByRoot: {}, cursor: null, activePane: 'tree', panes: {},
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

describe('savedTabs and the Claude mark', () => {
  it('round trips the mark as a flag, and a marked tab is permanent', () => {
    const v = { tabs: [{ path: '/r/a.md', permanent: false, source: 'claude' }, { path: '/r/b.md', permanent: true }], active: '/r/a.md' }
    expect(savedTabs(JSON.parse(JSON.stringify(savedTabs(v))))).toEqual({
      tabs: [{ path: '/r/a.md', permanent: true, source: 'claude' }, { path: '/r/b.md', permanent: true }],
      active: '/r/a.md',
    })
  })

  it.each([['other'], [1], [null], [{}], [true]])('drops a corrupt source %j and keeps the tab', (source) => {
    expect(savedTabs({ tabs: [{ path: '/r/a.md', permanent: true, source }], active: null })?.tabs).toEqual([{ path: '/r/a.md', permanent: true }])
  })

  it('loads tabs saved before the mark existed', () => {
    expect(savedTabs({ tabs: [{ path: '/r/a.md', permanent: false }], active: '/r/a.md' })).toEqual({ tabs: [{ path: '/r/a.md', permanent: false }], active: '/r/a.md' })
  })
})

describe('savedTabs and hidden Claude tabs', () => {
  it('keeps the hidden flag on a Claude tab and drops it from any other', () => {
    const v = { tabs: [
      { path: '/r/a.md', permanent: true, source: 'claude', hidden: true },
      { path: '/r/b.md', permanent: true, hidden: true },
      { path: '/r/c.md', permanent: true, source: 'claude', hidden: 'yes' },
    ], active: null }
    expect(savedTabs(v)?.tabs).toEqual([
      { path: '/r/a.md', permanent: true, source: 'claude', hidden: true },
      { path: '/r/b.md', permanent: true },
      { path: '/r/c.md', permanent: true, source: 'claude' },
    ])
  })
})

describe('savedTabs', () => {
  it.each([null, 5, 'x', [], {}, { tabs: 'x' }, { tabs: {} }])('%j is rejected', (v) => {
    expect(savedTabs(v)).toBeNull()
  })

  it('keeps valid tabs and drops corrupt entries, repeats and empty paths', () => {
    const t = savedTabs({
      tabs: [{ path: '/a/1', permanent: true }, null, 7, { path: 3 }, { path: '' }, { path: '/a/1' }, { path: '/a/2', permanent: 'yes' }, { path: '/a/3' }],
      active: '/a/2',
    })
    expect(t).toEqual({ tabs: [{ path: '/a/1', permanent: true }, { path: '/a/2', permanent: false }, { path: '/a/3', permanent: false }], active: '/a/2' })
  })

  it('forgets an active tab that is not in the list', () => {
    expect(savedTabs({ tabs: [{ path: '/a/1', permanent: true }], active: '/a/9' })?.active).toBeNull()
    expect(savedTabs({ tabs: [{ path: '/a/1', permanent: true }], active: 4 })?.active).toBeNull()
  })

  it('keeps at most MAX_TABS', () => {
    const tabs = Array.from({ length: MAX_TABS + 5 }, (_, i) => ({ path: `/a/${i}`, permanent: true }))
    expect(savedTabs({ tabs })?.tabs).toHaveLength(MAX_TABS)
  })

  it('loadApp ignores corrupt tabsByRoot values without blanking the rest', () => {
    const a = loadApp({ root: '/a', tabsByRoot: { '/a': { tabs: [{ path: '/a/1' }], active: '/a/1' }, '/b': 'junk', '/c': { tabs: 3 } } })
    expect(a.root).toBe('/a')
    expect(Object.keys(a.tabsByRoot)).toEqual(['/a'])
    expect(loadApp({ tabsByRoot: [1, 2] }).tabsByRoot).toEqual({})
  })
})

describe('saved records', () => {
  it('a saved __proto__ key is dropped instead of becoming the prototype', () => {
    const sel = { base: { kind: 'rev', value: 'HEAD' }, compare: { kind: 'worktree' }, mode: 'direct' }
    const g = loadGit(readJson(JSON.stringify({ selections: { '/r': sel } }).replace('{"/r"', `{"__proto__":${JSON.stringify(sel)},"/r"`)))
    expect(Object.getPrototypeOf(g.selections)).toBe(Object.prototype)
    expect(Object.keys(g.selections)).toEqual(['/r'])
  })
})
