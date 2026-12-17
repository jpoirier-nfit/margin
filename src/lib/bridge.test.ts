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
    expect(s.getApp().tabs.tabs).toEqual([{ path: '/a/docs/plan.md', permanent: true }])
    expect(s.getApp().expanded).toContain('/a/docs')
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
      { path: '/a/src/main.ts', permanent: true },
    ])
    expect(b.hasUnsavedNotes(s.getApp(), false)).toBe(true)
    s.setNoteDirty('/a/note.md', false)
    expect(b.hasUnsavedNotes(s.getApp(), false)).toBe(false)
  })

  it('counts the open editor only while a note is being edited', () => {
    expect(b.hasUnsavedNotes({ editPath: null, dirtyNotes: [] }, true)).toBe(false)
    expect(b.hasUnsavedNotes({ editPath: '/a/n.md', dirtyNotes: [] }, true)).toBe(true)
    expect(b.hasUnsavedNotes({ editPath: null, dirtyNotes: ['/a/n.md'] }, false)).toBe(true)
  })
})
