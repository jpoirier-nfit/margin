import { describe, expect, it } from 'vitest'
import {
  closeAll, closeOthers, closeTab, dropTabs, emptyTabs, hideTab, MAX_TABS, moveTab, openTab, openTabInBackground, promoteTab, restoresScroll, restoreTabs,
  toSaved, unmarkTab, visibleTabs, withPinnedTabs,
  type Protected, type Tabs,
} from './tabs'

const none: Protected = { pinned: [], dirty: [] }
const R = '/r'
const f = (n: number | string) => `${R}/f${n}.md`

function openAll(paths: string[], permanent: boolean, keep = none, from: Tabs = emptyTabs): Tabs {
  return paths.reduce((t, p) => openTab(t, p, permanent, keep).tabs, from)
}
const paths = (t: Tabs) => t.tabs.map((x) => x.path)

describe('openTab', () => {
  it('a single click replaces the preview tab in place', () => {
    const t = openAll([f(1), f(2)], false)
    expect(t.tabs).toEqual([{ path: f(2), permanent: false }])
    expect(t.active).toBe(f(2))
  })

  it('a double click keeps the file, and the next single click opens a separate preview', () => {
    let t = openTab(emptyTabs, f(1), false, none).tabs
    t = openTab(t, f(1), true, none).tabs
    t = openTab(t, f(2), false, none).tabs
    t = openTab(t, f(3), false, none).tabs
    expect(t.tabs).toEqual([{ path: f(1), permanent: true }, { path: f(3), permanent: false }])
    expect(t.active).toBe(f(3))
  })

  it('opening a file that already has a tab only activates it', () => {
    let t = openAll([f(1), f(2)], true)
    t = openTab(t, f(1), false, none).tabs
    expect(paths(t)).toEqual([f(1), f(2)])
    expect(t.active).toBe(f(1))
    expect(t.tabs[0].permanent).toBe(true)
  })

  it('a single click on the preview tab leaves it a preview, a double click promotes it', () => {
    let t = openTab(emptyTabs, f(1), false, none).tabs
    t = openTab(t, f(1), false, none).tabs
    expect(t.tabs[0].permanent).toBe(false)
    t = openTab(t, f(1), true, none).tabs
    expect(t.tabs[0].permanent).toBe(true)
  })

  it('a permanent open next to a preview keeps the preview', () => {
    let t = openTab(emptyTabs, f(1), false, none).tabs
    t = openTab(t, f(2), true, none).tabs
    expect(paths(t)).toEqual([f(1), f(2)])
  })
})

describe('the tab cap', () => {
  const full = () => openAll(Array.from({ length: MAX_TABS }, (_, i) => f(i)), true)

  it('closes the least recently shown permanent tab', () => {
    let t = full()
    t = openTab(t, f(0), false, none).tabs // f0 is now the most recent
    t = openTab(t, f(99), true, none).tabs
    expect(t.tabs).toHaveLength(MAX_TABS)
    expect(paths(t)).not.toContain(f(1))
    expect(paths(t)).toContain(f(0))
    expect(t.active).toBe(f(99))
  })

  it('never closes a pinned tab, and moves on to the next least recent', () => {
    const t = openTab(full(), f(99), true, { pinned: [f(0)], dirty: [] }).tabs
    expect(paths(t)).toContain(f(0))
    expect(paths(t)).not.toContain(f(1))
  })

  it('never closes a dirty tab', () => {
    const t = openTab(full(), f(99), true, { pinned: [], dirty: [f(0), f(1)] }).tabs
    expect(paths(t)).toContain(f(0))
    expect(paths(t)).toContain(f(1))
    expect(paths(t)).not.toContain(f(2))
  })

  it('refuses a new tab when every tab is pinned or dirty', () => {
    const t = full()
    const keep = { pinned: paths(t).slice(0, 10), dirty: paths(t).slice(10) }
    const r = openTab(t, f(99), true, keep)
    expect(r.refused).toBe(true)
    expect(r.tabs).toBe(t)
  })

  it('closes the preview tab before any permanent one', () => {
    let t = openAll(Array.from({ length: MAX_TABS - 1 }, (_, i) => f(i)), true)
    t = openTab(t, f('p'), false, none).tabs
    t = openTab(t, f(99), true, none).tabs
    expect(paths(t)).not.toContain(f('p'))
    expect(paths(t)).toContain(f(0))
  })

  it('a preview open at the cap does not grow the list', () => {
    let t = openAll(Array.from({ length: MAX_TABS - 1 }, (_, i) => f(i)), true)
    t = openAll([f('a'), f('b'), f('c')], false, none, t)
    expect(t.tabs).toHaveLength(MAX_TABS)
  })
})

describe('closing', () => {
  it('closing the active tab shows the most recently shown remaining one', () => {
    let t = openAll([f(1), f(2), f(3)], true)
    t = openTab(t, f(1), false, none).tabs
    t = openTab(t, f(3), false, none).tabs
    expect(closeTab(t, f(3)).active).toBe(f(1))
  })

  it('closing the last tab leaves nothing active', () => {
    const t = closeTab(openAll([f(1)], true), f(1))
    expect(t).toEqual(emptyTabs)
  })

  it('closing an inactive tab keeps the active one', () => {
    const t = closeTab(openAll([f(1), f(2)], true), f(1))
    expect(t.active).toBe(f(2))
  })

  it('close others keeps the chosen and pinned tabs', () => {
    const t = closeOthers(openAll([f(1), f(2), f(3), f(4)], true), f(2), { pinned: [f(4)], dirty: [] })
    expect(paths(t)).toEqual([f(2), f(4)])
  })

  it('close others and close all leave a note with unsaved edits open', () => {
    const open = openAll([f(1), f(2), f(3)], true)
    expect(paths(closeOthers(open, f(1), { pinned: [], dirty: [f(3)] }))).toEqual([f(1), f(3)])
    expect(paths(closeAll(open, { pinned: [], dirty: [f(2)] }))).toEqual([f(2)])
  })

  it('close all keeps only pinned tabs and activates one of them', () => {
    const t = closeAll(openAll([f(1), f(2), f(3)], true), { pinned: [f(1)], dirty: [] })
    expect(paths(t)).toEqual([f(1)])
    expect(t.active).toBe(f(1))
  })

  it('close all with nothing pinned empties the list', () => {
    expect(closeAll(openAll([f(1), f(2)], true), none)).toEqual(emptyTabs)
  })
})

describe('the cap and Claude', () => {
  it('a file Claude opens when every tab is protected replaces the oldest Claude tab and says so', () => {
    let t = emptyTabs
    for (let i = 0; i < MAX_TABS; i++) t = openTab(t, f(i), true, none, 'claude').tabs
    const r = openTab(t, f('new'), true, none, 'claude')
    expect(r.refused).toBe(false)
    expect(r.closedClaudeTab).toBe(f(0))
    expect(paths(r.tabs)).toHaveLength(MAX_TABS)
    expect(paths(r.tabs)).toContain(f('new'))
    expect(openTab(t, f('mine'), true, none).refused).toBe(true)
  })

  it('a dirty or pinned Claude tab is never the one replaced', () => {
    let t = emptyTabs
    for (let i = 0; i < MAX_TABS; i++) t = openTab(t, f(i), true, none, 'claude').tabs
    const r = openTab(t, f('new'), true, { pinned: [f(0)], dirty: [f(1)] }, 'claude')
    expect(r.closedClaudeTab).toBe(f(2))
  })

  it('the tab in front is never the Claude tab replaced, even when it was shown least recently', () => {
    const tabs = Array.from({ length: MAX_TABS }, (_, i) => ({ path: f(i), permanent: true, source: 'claude' as const }))
    const t: Tabs = { tabs, active: f(0), recent: tabs.map((x) => x.path) }
    const r = openTab(t, f('new'), true, none, 'claude')
    expect(r.closedClaudeTab).toBe(f(1))
    expect(paths(r.tabs)).toContain(f(0))
  })
})

describe('promoteTab and moveTab', () => {
  it('promotes a preview tab without activating anything', () => {
    let t = openAll([f(1), f(2)], true)
    t = openTab(t, f(3), false, none).tabs
    t = promoteTab(t, f(3))
    expect(t.tabs[2].permanent).toBe(true)
    expect(t.active).toBe(f(3))
  })

  it('reorders by moving a tab onto another', () => {
    const t = openAll([f(1), f(2), f(3)], true)
    expect(paths(moveTab(t, f(1), f(3)))).toEqual([f(2), f(3), f(1)])
    expect(paths(moveTab(t, f(3), f(1)))).toEqual([f(3), f(1), f(2)])
    expect(moveTab(t, f(1), '/nope')).toBe(t)
  })
})

describe('restoring', () => {
  it('rebuilds order, the active tab and the preview flag', () => {
    let t = openAll([f(1), f(2)], true)
    t = openTab(t, f(3), false, none).tabs
    t = openTab(t, f(1), false, none).tabs
    const back = restoreTabs(toSaved(t), R)
    expect(back.tabs).toEqual(t.tabs)
    expect(back.active).toBe(f(1))
  })

  it('keeps at most the cap of saved tabs', () => {
    const saved = { tabs: Array.from({ length: MAX_TABS + 5 }, (_, i) => ({ path: f(i), permanent: true })), active: null }
    expect(restoreTabs(saved, R).tabs).toHaveLength(MAX_TABS)
  })

  it('restores tabs saved under the disk root', () => {
    const saved = { tabs: [{ path: '/etc/hosts', permanent: true }, { path: '/', permanent: true }], active: '/etc/hosts' }
    const t = restoreTabs(saved, '/')
    expect(paths(t)).toEqual(['/etc/hosts'])
    expect(t.active).toBe('/etc/hosts')
  })

  it('drops tabs outside the root and nothing from a missing save', () => {
    const saved = { tabs: [{ path: f(1), permanent: true }, { path: '/other/x.md', permanent: true }], active: '/other/x.md' }
    const t = restoreTabs(saved, R)
    expect(paths(t)).toEqual([f(1)])
    expect(t.active).toBeNull()
    expect(restoreTabs(undefined, R)).toEqual(emptyTabs)
  })

  it('a file that no longer exists is pruned and the active tab moves on', () => {
    const t = restoreTabs({ tabs: [{ path: f(1), permanent: true }, { path: f(2), permanent: true }], active: f(2) }, R)
    const pruned = dropTabs(t, new Set([f(2)]))
    expect(paths(pruned)).toEqual([f(1)])
    expect(pruned.active).toBe(f(1))
  })
})

describe('hiding a Claude tab', () => {
  const ai = (path: string, hidden = false) => ({ path, permanent: true, source: 'claude' as const, ...(hidden && { hidden: true as const }) })

  it('keeps the tab, takes it out of the strip and hands active to the most recently shown visible tab', () => {
    let t = openAll([f(1), f(2)], true)
    t = openTab(t, f(3), true, none, 'claude').tabs
    t = openTab(t, f(1), false, none).tabs
    t = openTab(t, f(3), false, none).tabs
    const h = hideTab(t, f(3))
    expect(h.tabs).toContainEqual(ai(f(3), true))
    expect(visibleTabs(h).map((x) => x.path)).toEqual([f(1), f(2)])
    expect(h.active).toBe(f(1))
    expect(h.recent).not.toContain(f(3))
  })

  it('a closed active tab hands over to a visible tab, never a hidden one', () => {
    let t = openAll([f(1)], true)
    t = openTab(t, f(2), true, none, 'claude').tabs
    t = openTab(t, f(3), true, none).tabs
    t = openTab(t, f(2), false, none).tabs
    t = hideTab(t, f(2))
    t = openTab(t, f(3), false, none).tabs
    expect(closeTab(t, f(3)).active).toBe(f(1))
    expect(dropTabs({ tabs: [ai(f(1), true), { path: f(2), permanent: true }], active: f(2), recent: [f(1), f(2)] }, new Set([f(2)])).active).toBeNull()
  })

  it('at the cap a hidden tab is closed first', () => {
    let t = openAll(Array.from({ length: MAX_TABS - 1 }, (_, i) => f(i)), true)
    t = hideTab(openTab(t, f('ai'), true, none, 'claude').tabs, f('ai'))
    const r = openTab(t, f('new'), true, none)
    expect(r.closedHiddenTab).toBe(f('ai'))
    expect(paths(r.tabs)).not.toContain(f('ai'))
    expect(paths(r.tabs)).toContain(f(0))
  })

  it('at the cap a hidden tab with unsaved edits stays and another tab closes', () => {
    let t = openAll(Array.from({ length: MAX_TABS - 1 }, (_, i) => f(i)), true)
    t = hideTab(openTab(t, f('ai'), true, none, 'claude').tabs, f('ai'))
    const r = openTab(t, f('new'), true, { pinned: [], dirty: [f('ai')] })
    expect(r.closedHiddenTab).toBeUndefined()
    expect(paths(r.tabs)).toContain(f('ai'))
    expect(paths(r.tabs)).not.toContain(f(0))
  })

  it('refuses a tab the owner opened', () => {
    const t = openAll([f(1)], true)
    expect(hideTab(t, f(1))).toBe(t)
  })

  it('opening the file again shows it, and keeps the mark', () => {
    const t = hideTab(openTab(emptyTabs, f(1), true, none, 'claude').tabs, f(1))
    expect(t.active).toBeNull()
    expect(openTab(t, f(1), false, none).tabs.tabs).toEqual([ai(f(1))])
  })

  it('unmarkTab drops the mark and the hiding', () => {
    const t = hideTab(openTab(emptyTabs, f(1), true, none, 'claude').tabs, f(1))
    expect(unmarkTab(t, f(1)).tabs).toEqual([{ path: f(1), permanent: true }])
  })

  it('restoreTabs never makes a hidden tab the active one', () => {
    const t = restoreTabs({ tabs: [{ path: f(1), permanent: true }, ai(f(2), true)], active: f(2) }, R)
    expect(t.active).toBeNull()
    expect(t.tabs[1]).toEqual(ai(f(2), true))
  })
})

describe('openTabInBackground', () => {
  const keep = { pinned: [], dirty: [] }
  const base = (): Tabs => ({ tabs: [{ path: '/r/note.md', permanent: true }], active: '/r/note.md', recent: ['/r/note.md'] })

  it('adds a permanent Claude tab and leaves the active tab in front, last in recent', () => {
    const { tabs, refused } = openTabInBackground(base(), '/r/a.ts', keep, 'claude')
    expect(refused).toBe(false)
    expect(tabs.active).toBe('/r/note.md')
    expect(tabs.tabs[1]).toEqual({ path: '/r/a.ts', permanent: true, source: 'claude' })
    expect(tabs.recent).toEqual(['/r/a.ts', '/r/note.md'])
  })

  it('leaves an open tab alone and only shows a hidden one again', () => {
    const t = openTabInBackground(base(), '/r/a.ts', keep, 'claude').tabs
    expect(openTabInBackground(t, '/r/a.ts', keep, 'claude').tabs).toBe(t)
    const hidden = { ...t, tabs: t.tabs.map((x) => (x.path === '/r/a.ts' ? { ...x, hidden: true as const } : x)), recent: ['/r/note.md'] }
    const back = openTabInBackground(hidden, '/r/a.ts', keep, 'claude').tabs
    expect(back.tabs[1].hidden).toBeUndefined()
    expect(back.active).toBe('/r/note.md')
  })

  it('is refused at the cap like a front open', () => {
    let t = base()
    for (let i = 0; i < MAX_TABS - 1; i++) t = openTab(t, `/r/${i}`, true, keep).tabs
    const all = { pinned: t.tabs.map((x) => x.path), dirty: [] }
    expect(openTabInBackground(t, '/r/new', all, 'claude').refused).toBe(true)
  })
})

describe('restoresScroll', () => {
  it('puts the saved scroll back unless a line or a heading was asked for in that file', () => {
    const none = { jumpTo: null, anchorTo: null }
    expect(restoresScroll(none, '/a.md')).toBe(true)
    expect(restoresScroll({ ...none, jumpTo: { path: '/a.md' } }, '/a.md')).toBe(false)
    expect(restoresScroll({ ...none, anchorTo: { path: '/a.md' } }, '/a.md')).toBe(false)
    expect(restoresScroll({ jumpTo: { path: '/b.md' }, anchorTo: { path: '/b.md' } }, '/a.md')).toBe(true)
  })
})

describe('pinned tabs', () => {
  it('adds a permanent tab for each pinned file with none, after the open tabs, leaving the active one', () => {
    const t = openAll([f(1), f(2)], true)
    const r = withPinnedTabs(t, [f(2), f(3), f(3), '/elsewhere/x.md'], R)
    expect(r.tabs).toEqual([...t.tabs, { path: f(3), permanent: true }])
    expect(r.active).toBe(t.active)
    expect(r.recent).toEqual([f(3), ...t.recent])
  })

  it('returns the same tabs when every pinned file already has a tab or there is no root', () => {
    const t = openAll([f(1)], false)
    expect(withPinnedTabs(t, [f(1)], R)).toBe(t)
    expect(withPinnedTabs(t, [f(2)], null)).toBe(t)
  })
})
