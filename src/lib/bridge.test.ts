import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

type Store = typeof import('./store')
type Bridge = typeof import('./bridge')
let s: Store
let b: Bridge

beforeEach(async () => {
  vi.resetModules()
  s = await import('./store')
  b = await import('./bridge')
  await s.setRoot('/a')
})

describe('margin_check_for_updates', () => {
  it('passes check_update to the toolbar request and opens, closes or selects nothing', async () => {
    const u = await import('./updateRequest')
    let asked = 0
    const off = u.onUpdateCheckRequest(() => void asked++)
    const before = JSON.stringify(s.getApp())
    b.handleDisplay({ action: 'check_update' })
    expect(asked).toBe(1)
    expect(JSON.stringify(s.getApp())).toBe(before)
    off()
    b.handleDisplay({ action: 'check_update' })
    expect(asked).toBe(1)
  })
})

describe('the bridge and preview tabs', () => {
  it('margin_open_file opens a permanent tab that the next single click does not replace', () => {
    b.openFromBridge('/a/docs/plan.md')
    expect(s.getApp().tabs.tabs).toEqual([{ path: '/a/docs/plan.md', permanent: true, source: 'claude' }])
    s.select('/a/other.md')
    expect(s.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/docs/plan.md', '/a/other.md'])
  })

  it('a file the AI opens leaves the tree where the owner put it: open folders, cursor and selection', () => {
    s.openDir('/a/notes')
    s.openFile('/a/notes/mine.md')
    const before = { expanded: s.getApp().expanded, cursor: s.getApp().cursor }
    b.openFromBridge('/a/deep/src/plan.md')
    expect(s.getApp().selected).toBe('/a/deep/src/plan.md')
    expect(s.getApp().expanded).toEqual(before.expanded)
    expect(s.getApp().cursor).toBe('/a/notes/mine.md')
    expect(s.shownByAi(s.getApp())).toBe(true)
    s.openFile('/a/notes/mine.md')
    expect(s.shownByAi(s.getApp())).toBe(false)
  })

  it('opening a file from Claude keeps the tab of a note with unsaved edits, and it still counts as unsaved', () => {
    s.select('/a/note.md')
    s.setEditPath('/a/note.md')
    s.setNoteDirty('/a/note.md', true)
    b.openFromBridge('/a/src/main.ts')
    expect(s.getApp().selected).toBe('/a/src/main.ts')
    expect(s.getApp().tabs.tabs).toEqual([
      { path: '/a/note.md', permanent: true },
      { path: '/a/src/main.ts', permanent: true, source: 'claude' },
    ])
    expect(b.hasUnsavedNotes(s.getApp(), false)).toBe(true)
    s.setNoteDirty('/a/note.md', false)
    expect(b.hasUnsavedNotes(s.getApp(), false)).toBe(false)
  })

  it('marks a bridge-open tab as Claude opened and a user-open tab not', () => {
    s.openFile('/a/mine.md', true)
    b.openFromBridge('/a/theirs.md')
    expect(s.getApp().tabs.tabs).toEqual([
      { path: '/a/mine.md', permanent: true },
      { path: '/a/theirs.md', permanent: true, source: 'claude' },
    ])
  })

  it('re-opening a Claude file only activates it, editing it keeps the mark and pinning it clears the mark', () => {
    b.openFromBridge('/a/theirs.md')
    s.select('/a/other.md')
    b.openFromBridge('/a/theirs.md')
    expect(s.getApp().tabs.tabs.filter((t) => t.path === '/a/theirs.md')).toEqual([{ path: '/a/theirs.md', permanent: true, source: 'claude' }])
    expect(s.getApp().tabs.active).toBe('/a/theirs.md')
    s.setEditPath('/a/theirs.md')
    expect(s.getApp().tabs.tabs.find((t) => t.path === '/a/theirs.md')?.source).toBe('claude')
    s.pin('/a/theirs.md')
    expect(s.getApp().tabs.tabs.find((t) => t.path === '/a/theirs.md')?.source).toBeUndefined()
  })

  it('Close others and Close all keep Claude tabs', () => {
    b.openFromBridge('/a/theirs.md')
    s.openFile('/a/x.md', true)
    s.openFile('/a/y.md', true)
    s.closeOtherTabs('/a/y.md')
    expect(s.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/theirs.md', '/a/y.md'])
    s.closeAllTabs()
    expect(s.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/theirs.md'])
    s.closeFileTab('/a/theirs.md')
    expect(s.getApp().tabs.tabs).toEqual([])
  })

  it('counts the open editor only while a note is being edited', () => {
    expect(b.hasUnsavedNotes({ editPath: null, dirtyNotes: [] }, true)).toBe(false)
    expect(b.hasUnsavedNotes({ editPath: '/a/n.md', dirtyNotes: [] }, true)).toBe(true)
    expect(b.hasUnsavedNotes({ editPath: null, dirtyNotes: ['/a/n.md'] }, false)).toBe(true)
  })
})
