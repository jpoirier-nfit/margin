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

describe('pinned files live in the one tab strip', () => {
  const paths = () => s.getApp().tabs.tabs.map((t) => t.path)

  it('pinning an open file marks its tab and adds no second one', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.pin('/a/one.md')
    expect(paths()).toEqual(['/a/one.md'])
    expect(s.getApp().pinned).toEqual(['/a/one.md'])
  })

  it('pinning a file with no tab gives it a permanent tab', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.pin('/a/two.md')
    expect(s.getApp().tabs.tabs).toEqual([
      { path: '/a/one.md', permanent: true },
      { path: '/a/two.md', permanent: true },
    ])
    expect(s.getApp().selected).toBe('/a/one.md')
  })

  it('old saved pins with no saved tabs still load, each as a tab', async () => {
    storage.set('margin.state.v1', JSON.stringify({ root: '/a', pinsByRoot: { '/a': ['/a/p1.md', '/a/p2.md'], '/b': ['/b/q.md'] } }))
    vi.resetModules()
    const again = await import('./store')
    expect(again.getApp().pinned).toEqual(['/a/p1.md', '/a/p2.md'])
    expect(again.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/a/p1.md', '/a/p2.md'])
    await again.setRoot('/b')
    expect(again.getApp().tabs.tabs.map((t) => t.path)).toEqual(['/b/q.md'])
  })

  it('a pinned tab is not closed (middle-click, Cmd-W and the menu all go through closeFileTab), even when forced', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    s.pin('/a/one.md')
    await s.closeFileTab('/a/one.md')
    await s.closeFileTab('/a/one.md', true)
    expect(paths()).toEqual(['/a/one.md', '/a/two.md'])
    expect(s.getApp().pinned).toEqual(['/a/one.md'])
  })

  it('Close others and Close all leave pinned tabs in place', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    s.openFile('/a/three.md', true)
    s.pin('/a/one.md')
    s.closeOtherTabs('/a/three.md')
    expect(paths()).toEqual(['/a/one.md', '/a/three.md'])
    s.closeAllTabs()
    expect(paths()).toEqual(['/a/one.md'])
  })

  it('unpin takes the pin off and leaves the tab open; then the tab closes as usual', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.pin('/a/one.md')
    s.unpin('/a/one.md')
    expect(s.getApp().pinned).toEqual([])
    expect(paths()).toEqual(['/a/one.md'])
    await s.closeFileTab('/a/one.md')
    expect(paths()).toEqual([])
  })

  it('a pinned file that is missing keeps a tab, marked missing, and Unpin removes the pin', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.openFile('/a/two.md', true)
    s.pin('/a/one.md')
    gone.add('/a/one.md')
    gone.add('/a/two.md')
    await s.pruneMissingTabs()
    expect(paths()).toEqual(['/a/one.md'])
    expect(s.getApp().missingFiles).toEqual(['/a/one.md'])
    expect(s.getApp().pinned).toEqual(['/a/one.md'])
    s.unpin('/a/one.md')
    expect(s.getApp().pinned).toEqual([])
    expect(paths()).toEqual(['/a/one.md'])
  })

  it('a missing pinned file found again is no longer marked missing', async () => {
    await s.setRoot('/a')
    s.pin('/a/one.md')
    gone.add('/a/one.md')
    await s.pruneMissingTabs()
    expect(s.getApp().missingFiles).toEqual(['/a/one.md'])
    gone.clear()
    await s.pruneMissingTabs()
    expect(s.getApp().missingFiles).toEqual([])
  })

  it('pinned tabs are never closed to make room: with 20 pinned files a new file is refused and the notice says to unpin', async () => {
    await s.setRoot('/a')
    for (let i = 0; i < 20; i++) s.pin(`/a/p${i}.md`)
    s.openFile('/a/new.md', true)
    expect(paths()).not.toContain('/a/new.md')
    expect(s.getApp().tabNotice).toBe('Too many open tabs: unpin or close one to open another.')
  })

  it('the missing marks are not saved', async () => {
    await s.setRoot('/a')
    s.pin('/a/one.md')
    gone.add('/a/one.md')
    await s.pruneMissingTabs()
    expect(storage.get('margin.state.v1')).not.toContain('missingFiles')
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

  it('a click on a path part reveals a folder in the tree, opening it and the folders above it', async () => {
    await s.setRoot('/a')
    s.openFile('/a/one.md', true)
    s.revealInTree('/a/x/docs', true)
    const app = s.getApp()
    expect(app.expanded).toEqual(expect.arrayContaining(['/a/x', '/a/x/docs']))
    expect(app.cursor).toBe('/a/x/docs')
    expect(app.revealTo?.path).toBe('/a/x/docs')
    expect(app.selected).toBe('/a/one.md')
    expect(paths()).toEqual(['/a/one.md'])
  })

  it('a click on the file part reveals the file: the folders above it open, the file itself is not added as a folder', async () => {
    await s.setRoot('/a')
    s.openFile('/a/x/deep/plan.md', true)
    s.revealInTree('/a/x/deep/plan.md', false)
    const app = s.getApp()
    expect(app.expanded).toEqual(expect.arrayContaining(['/a/x', '/a/x/deep']))
    expect(app.expanded).not.toContain('/a/x/deep/plan.md')
    expect(app.cursor).toBe('/a/x/deep/plan.md')
  })

  it('each reveal is a new scroll request, cleared once the row has scrolled; paths outside the open folder are ignored', async () => {
    await s.setRoot('/a')
    s.revealInTree('/a/x', true)
    const first = s.getApp().revealTo
    s.revealInTree('/a/x', true)
    expect(s.getApp().revealTo?.nonce).not.toBe(first?.nonce)
    s.clearRevealTo()
    expect(s.getApp().revealTo).toBeNull()
    s.revealInTree('/elsewhere/y', true)
    s.revealInTree('/ab', true)
    expect(s.getApp().revealTo).toBeNull()
    expect(s.getApp().cursor).toBe('/a/x')
  })

  it('a reveal whose row never appears is dropped after a short wait; a newer reveal is not', async () => {
    await s.setRoot('/a')
    vi.useFakeTimers()
    try {
      s.revealInTree('/a/x', true)
      vi.advanceTimersByTime(s.REVEAL_WAIT_MS - 1)
      s.revealInTree('/a/y', true)
      vi.advanceTimersByTime(1)
      expect(s.getApp().revealTo?.path).toBe('/a/y')
      vi.advanceTimersByTime(s.REVEAL_WAIT_MS)
      expect(s.getApp().revealTo).toBeNull()
      expect(s.getApp().cursor).toBe('/a/y')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the open folder part puts the cursor on the root without opening anything', async () => {
    await s.setRoot('/a')
    const before = [...s.getApp().expanded]
    s.revealInTree('/a', true)
    expect(s.getApp().cursor).toBe('/a')
    expect(s.getApp().expanded).toEqual(before)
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
