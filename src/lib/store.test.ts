import { beforeEach, describe, expect, it, vi } from 'vitest'

const gone = vi.hoisted(() => new Set<string>())
const homeCalls = vi.hoisted(() => ({ n: 0 }))

const prompt = vi.hoisted(() => ({ answer: false, asked: [] as string[] }))
vi.mock('./unsavedPrompt', () => ({
  confirmUnsaved: async (m: string) => (prompt.asked.push(m), prompt.answer),
}))

vi.mock('./api', () => ({
  api: {
    stat: async (p: string) => {
      if (gone.has(p)) throw new Error('missing')
      return { size: 1 }
    },
    canonicalize: async (p: string) => p,
    homeDir: async () => (homeCalls.n++, '/Users/demo'),
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})

type Store = typeof import('./store')
let s: Store

beforeEach(async () => {
  gone.clear()
  storage.clear()
  vi.resetModules()
  s = await import('./store')
})

describe('back and forward', () => {
  it('goes back to the previous file after browsing two files', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.select('/a/two.md')
    await s.navigateHistory(-1)
    expect(s.getApp().selected).toBe('/a/one.md')
    await s.navigateHistory(1)
    expect(s.getApp().selected).toBe('/a/two.md')
  })

  it('can go back from the first file to the root it was opened under', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    expect(s.getApp().history.index).toBe(1)
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/a')
  })

  it('keeps history across a root change and steps back into the earlier root', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    await s.setRoot('/b')
    s.select('/b/two.md')
    await s.navigateHistory(-1)
    await s.navigateHistory(-1)
    expect(s.getApp().root).toBe('/a')
    expect(s.getApp().selected).toBe('/a/one.md')
    await s.navigateHistory(1)
    await s.navigateHistory(1)
    expect(s.getApp().root).toBe('/b')
    expect(s.getApp().selected).toBe('/b/two.md')
    expect(s.getApp().history.entries).toHaveLength(4)
  })

  it('records folder clicks and reopens the folder when stepping back to it', async () => {
    await s.setRoot('/a')
    s.openDir('/a/docs')
    s.select('/a/docs/x/one.md')
    s.openDir('/a/docs')
    await s.navigateHistory(-1)
    expect(s.getApp().selected).toBe('/a/docs/x/one.md')
    expect(s.getApp().expanded).toContain('/a/docs/x')
    await s.navigateHistory(-1)
    expect(s.getApp().cursor).toBe('/a/docs')
    expect(s.getApp().expanded).toContain('/a/docs')
  })

  it('does not record the steps themselves', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.select('/a/two.md')
    await s.navigateHistory(-1)
    await s.navigateHistory(-1)
    expect(s.getApp().history.entries).toHaveLength(3)
  })

  it('starts each session with an empty history', async () => {
    storage.set('margin.state.v1', JSON.stringify({ root: '/a', history: { entries: ['/a/x'], index: 0 } }))
    vi.resetModules()
    s = await import('./store')
    expect(s.getApp().history.entries).toEqual([])
  })
})

describe('files panes', () => {
  it('gives a new pane its own root and makes it the active one', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    const id = s.addTreePane('/b')
    expect(id).toBe('tree:2')
    expect(s.getApp().activePane).toBe('tree:2')
    expect(s.getApp().root).toBe('/b')
    expect(s.getApp().selected).toBe('/a/one.md')
    expect(s.paneView(s.getApp(), 'tree').root).toBe('/a')
    expect(s.paneView(s.getApp(), 'tree:2').root).toBe('/b')
  })

  it('keeps expanded folders and history per pane', async () => {
    await s.setRoot('/a')
    s.openDir('/a/docs')
    s.addTreePane('/b')
    s.openDir('/b/src')
    expect(s.paneView(s.getApp(), 'tree').expanded).toEqual(['/a/docs'])
    expect(s.paneView(s.getApp(), 'tree:2').expanded).toEqual(['/b/src'])
    s.activatePane('tree')
    expect(s.getApp().root).toBe('/a')
    expect(s.getApp().expanded).toEqual(['/a/docs'])
    expect(s.getApp().history.entries.map((e) => e.root)).toEqual(['/a', '/a'])
  })

  it('keeps the global selection when the active pane changes', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.addTreePane('/b')
    s.activatePane('tree')
    expect(s.getApp().selected).toBe('/a/one.md')
  })

  it('removing the active pane returns to the first one and drops its state', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    s.removeTreePane('tree:2')
    expect(s.getApp().activePane).toBe('tree')
    expect(s.getApp().root).toBe('/a')
    expect(s.getApp().panes).toEqual({})
  })

  it('removing an inactive pane only drops its state', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    s.activatePane('tree')
    s.removeTreePane('tree:2')
    expect(s.getApp().root).toBe('/a')
    expect(Object.keys(s.getApp().panes)).toEqual([])
  })

  it('an active pane missing from the dock hands over to the first pane', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    s.pruneTreePanes(['tree'])
    expect(s.getApp().activePane).toBe('tree')
    expect(s.getApp().root).toBe('/a')
  })

  it('prunes stored panes that are not in the dock', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    s.activatePane('tree')
    s.pruneTreePanes(['tree'])
    expect(s.getApp().panes).toEqual({})
  })

  it('a file deleted outside Margin under an unwatched pane leaves the tree when the window regains focus', async () => {
    await s.setRoot('/a')
    s.addTreePane('/b')
    const win = new EventTarget()
    const off = s.refreshTreeOnFocus(win)
    const before = s.getApp().tick
    win.dispatchEvent(new Event('focus'))
    expect(s.getApp().tick).toBe(before + 1)
    expect(s.getApp().changed).toEqual([])
    off()
    win.dispatchEvent(new Event('focus'))
    expect(s.getApp().tick).toBe(before + 1)
  })
})

describe('preview tabs', () => {
  const paths = () => s.getApp().tabs.tabs.map((t) => t.path)

  it('a single click replaces the preview tab and a double click keeps the file', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.select('/a/two.md')
    expect(paths()).toEqual(['/a/two.md'])
    s.openFile('/a/two.md', true)
    s.select('/a/three.md')
    expect(paths()).toEqual(['/a/two.md', '/a/three.md'])
    expect(s.getApp().selected).toBe('/a/three.md')
  })

  it('reopening a file with a tab activates it', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    s.select('/a/one.md')
    expect(paths()).toEqual(['/a/one.md', '/a/two.md'])
    expect(s.getApp().tabs.active).toBe('/a/one.md')
  })

  it('history navigation activates a tab that is open and opens one that is not', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    await s.navigateHistory(-1)
    expect(s.getApp().tabs.active).toBe('/a/one.md')
    expect(paths()).toEqual(['/a/one.md', '/a/two.md'])
    s.closeFileTab('/a/two.md')
    await s.navigateHistory(1)
    expect(s.getApp().selected).toBe('/a/two.md')
    expect(s.getApp().tabs.tabs.find((t) => t.path === '/a/two.md')?.permanent).toBe(false)
  })

  it('closing the active tab shows the previous one and records no history visit', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    const before = s.getApp().history
    s.closeFileTab('/a/two.md')
    expect(s.getApp().selected).toBe('/a/one.md')
    expect(s.getApp().history).toBe(before)
    s.closeFileTab('/a/one.md')
    expect(s.getApp().selected).toBeNull()
  })

  it('pinning, editing and unsaved edits make a preview tab permanent', async () => {
    await s.setRoot('/a')
    s.select('/a/one.md')
    s.pin('/a/one.md')
    expect(s.getApp().tabs.tabs[0].permanent).toBe(true)
    s.select('/a/two.md')
    s.setNoteDirty('/a/two.md', true)
    expect(s.getApp().tabs.tabs.map((t) => t.permanent)).toEqual([true, true])
  })

  it('close all and close others leave pinned tabs, dirty or not', async () => {
    await s.setRoot('/a')
    for (const f of ['one', 'two', 'three']) s.openFile(`/a/${f}.md`, true)
    s.pin('/a/one.md')
    s.closeOtherTabs('/a/three.md')
    expect(paths()).toEqual(['/a/one.md', '/a/three.md'])
    s.closeAllTabs()
    expect(paths()).toEqual(['/a/one.md'])
    expect(s.getApp().selected).toBe('/a/one.md')
  })

  it('never closes a dirty tab to make room and says so when it cannot', async () => {
    await s.setRoot('/a')
    for (let i = 0; i < 20; i++) {
      s.openFile(`/a/f${i}.md`, true)
      s.setNoteDirty(`/a/f${i}.md`, true)
    }
    s.openFile('/a/extra.md', true)
    expect(paths()).toHaveLength(20)
    expect(paths()).not.toContain('/a/extra.md')
    expect(s.getApp().selected).toBe('/a/f19.md')
    expect(s.getApp().tabNotice).not.toBeNull()
  })

  it('keeps each root its own tabs and restores them on relaunch', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.select('/a/two.md')
    await s.setRoot('/b')
    expect(paths()).toEqual([])
    s.openFile('/b/x.md', true)
    await s.setRoot('/a')
    expect(paths()).toEqual(['/a/one.md', '/a/two.md'])
    expect(s.getApp().selected).toBe('/a/two.md')

    vi.resetModules()
    const again = await import('./store')
    expect(again.getApp().tabs.tabs).toEqual([
      { path: '/a/one.md', permanent: true },
      { path: '/a/two.md', permanent: false },
    ])
    expect(again.getApp().selected).toBe('/a/two.md')
  })

  it('drops a restored tab whose file is gone, without an error', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    vi.resetModules()
    const again = await import('./store')
    gone.add('/a/two.md')
    await again.resumeRoot()
    expect(again.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/one.md'])
    expect(again.getApp().selected).toBe('/a/one.md')
    expect(again.getApp().error).toBeNull()
  })

  it('starts with no tabs when the saved ones are corrupt', async () => {
    storage.set('margin.state.v1', JSON.stringify({ root: '/a', selected: '/a/one.md', tabsByRoot: { '/a': { tabs: 'oops' } } }))
    vi.resetModules()
    const again = await import('./store')
    expect(again.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/one.md'])
  })
})

describe('repositories list and moves', () => {
  const paths = () => s.getApp().tabs.tabs.map((t) => t.path)

  it('showing a folder selects it and opens the folders down to it without a tab', async () => {
    await s.setRoot('/a')
    s.showFolder('/a/x/repo')
    expect(s.getApp().selected).toBe('/a/x/repo')
    expect(s.getApp().expanded).toEqual(expect.arrayContaining(['/a/x', '/a/x/repo']))
    expect(paths()).toEqual([])
    s.showFolder('/elsewhere')
    expect(s.getApp().selected).toBe('/a/x/repo')
  })

  it('revealing a folder opens the folders down to it and moves the cursor, leaving the shown file and tabs', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.revealFolder('/a/x/docs')
    expect(s.getApp().expanded).toEqual(expect.arrayContaining(['/a/x', '/a/x/docs']))
    expect(s.getApp().cursor).toBe('/a/x/docs')
    expect(s.getApp().selected).toBe('/a/one.md')
    expect(paths()).toEqual(['/a/one.md'])
    s.revealFolder('/a')
    expect(s.getApp().cursor).toBe('/a')
    expect(s.getApp().expanded).not.toContain('/a')
    s.revealFolder('/elsewhere')
    s.revealFolder('/ab')
    expect(s.getApp().cursor).toBe('/a')
  })

  it('a move onto the path of another open tab leaves one tab per path', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    s.followMoves([['/a/one.md', '/a/two.md']])
    expect(paths()).toEqual(['/a/two.md'])
    expect(new Set(s.getApp().tabs.recent).size).toBe(s.getApp().tabs.recent.length)
  })
})

describe('closing a note with unsaved edits', () => {
  it('asks when the save is refused and keeps the tab on No', async () => {
    const { NoteSaver, trackSaver } = await import('./noteSaver')
    await s.setRoot('/a')
    s.openFile('/a/n.md', true)
    const saver = new NoteSaver(() => Promise.reject('CHANGED_ON_DISK'), () => {}, { text: 'a', mtime: 1, crlf: false })
    const forget = trackSaver('/a/n.md', saver)
    saver.edit('mine')
    prompt.answer = false
    prompt.asked.length = 0
    await s.closeFileTab('/a/n.md')
    expect(prompt.asked[0]).toContain('"n.md" could not be saved')
    expect(s.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/n.md'])
    prompt.answer = true
    await s.closeFileTab('/a/n.md')
    expect(s.getApp().tabs.tabs).toEqual([])
    forget()
  })
})

describe('home folder', () => {
  it('is asked for once and kept in memory, not saved', async () => {
    homeCalls.n = 0
    expect(s.getApp().home).toBeNull()
    await s.loadHome()
    await s.loadHome()
    expect(s.getApp().home).toBe('/Users/demo')
    expect(homeCalls.n).toBe(1)
    s.dismissError()
    expect(JSON.parse(storage.get('margin.state.v1')!)).not.toHaveProperty('home')
  })
})
