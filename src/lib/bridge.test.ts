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

describe('the bridge and preview tabs', () => {
  it('margin_open_file opens a permanent tab that the next single click does not replace', () => {
    b.openFromBridge('/a/docs/plan.md')
    expect(s.getApp().tabs.tabs).toEqual([{ path: '/a/docs/plan.md', permanent: true, source: 'claude' }])
    expect(s.getApp().expanded).not.toContain('/a/docs')
    s.select('/a/other.md')
    expect(s.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/docs/plan.md', '/a/other.md'])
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

describe('an AI open leaves the tree where the owner is browsing', () => {
  /** The owner has opened /a/lib and clicked /a/lib/mine.ts in the tree. */
  function ownerBrowsing() {
    s.openDir('/a/lib')
    s.openFile('/a/lib/mine.ts')
    return { expanded: [...s.getApp().expanded], cursor: s.getApp().cursor }
  }

  it('margin_open_file shows the file but changes neither open folders, cursor nor marked row', () => {
    const before = ownerBrowsing()
    b.handleDisplay({ action: 'open', path: '/a/src/deep/x.ts' })
    const app = s.getApp()
    expect(app.selected).toBe('/a/src/deep/x.ts')
    expect(app.tabs.active).toBe('/a/src/deep/x.ts')
    expect(app.expanded).toEqual(before.expanded)
    expect(app.cursor).toBe(before.cursor)
    expect(app.selectedBy).toBe('ai')
    expect(s.treeMarks(app, app.cursor, '/a/src/deep/x.ts')).toBe(false)
    expect(s.treeMarks(app, app.cursor, '/a/lib/mine.ts')).toBe(true)
  })

  it('margin_focus_file (the backend sends it as Display::Open) leaves the tree the same way', () => {
    const before = ownerBrowsing()
    b.handleDisplay({ action: 'open', path: '/a/src/deep/x.ts', background: false })
    const app = s.getApp()
    expect(app.tabs.active).toBe('/a/src/deep/x.ts')
    expect(app.expanded).toEqual(before.expanded)
    expect(app.cursor).toBe(before.cursor)
    expect(app.selectedBy).toBe('ai')
    expect(s.treeMarks(app, app.cursor, '/a/src/deep/x.ts')).toBe(false)
  })

  it('margin_open_diff shows the diff but leaves the tree the same way', async () => {
    const before = ownerBrowsing()
    b.handleDisplay({ action: 'diff', path: '/a/src/deep/x.ts', repo: '/a', base: 'main', background: false })
    const app = s.getApp()
    expect(app.tabs.active).toBe('/a/src/deep/x.ts')
    expect(app.expanded).toEqual(before.expanded)
    expect(app.cursor).toBe(before.cursor)
    expect(app.selectedBy).toBe('ai')
    expect(s.treeMarks(app, app.cursor, '/a/src/deep/x.ts')).toBe(false)
    const g = (await import('./gitStore')).getGit()
    expect([g.viewMode, g.viewPath, g.aiDiff?.base]).toEqual(['diff', '/a/src/deep/x.ts', 'main'])
  })

  it('a split or a close from the AI does not touch the tree either', () => {
    const before = ownerBrowsing()
    b.handleDisplay({ action: 'split', path: '/a/src/y.ts' })
    b.handleDisplay({ action: 'close', path: '/a/src/y.ts' })
    expect(s.getApp().expanded).toEqual(before.expanded)
    expect(s.getApp().cursor).toBe(before.cursor)
  })

  it('the owner choosing the AI file (its tab, a click) marks it in the tree again', () => {
    ownerBrowsing()
    b.openFromBridge('/a/src/x.ts')
    s.openFile('/a/src/x.ts')
    const app = s.getApp()
    expect(app.selectedBy).toBe('owner')
    expect(app.cursor).toBe('/a/src/x.ts')
    expect(s.treeMarks(app, app.cursor, '/a/src/x.ts')).toBe(true)
  })

  it('the AI re-opening the file the owner chose keeps it the owner\'s', () => {
    ownerBrowsing()
    b.openFromBridge('/a/lib/mine.ts')
    expect(s.getApp().selectedBy).toBe('owner')
  })

  it('any other change of the shown file, such as closing the AI tab, is the owner\'s', () => {
    ownerBrowsing()
    b.openFromBridge('/a/src/x.ts')
    s.closeAiTab('/a/src/x.ts')
    expect(s.getApp().selected).toBe('/a/lib/mine.ts')
    expect(s.getApp().selectedBy).toBe('owner')
  })
})

describe('treeMarks', () => {
  it('marks the cursor, and the shown file only when the owner chose it', () => {
    expect(s.treeMarks({ selected: '/a/x', selectedBy: 'owner' }, null, '/a/x')).toBe(true)
    expect(s.treeMarks({ selected: '/a/x', selectedBy: 'ai' }, null, '/a/x')).toBe(false)
    expect(s.treeMarks({ selected: '/a/x', selectedBy: 'ai' }, '/a/y', '/a/y')).toBe(true)
    expect(s.treeMarks({ selected: null, selectedBy: 'owner' }, null, '/a/x')).toBe(false)
  })
})
