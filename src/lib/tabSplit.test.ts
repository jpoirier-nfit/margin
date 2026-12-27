import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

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
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

const { bindTabReturn, moveTabToSplit, splitTab, splitZone, zoneBox } = await import('./tabSplit')
const { isAiSplit, setDock } = await import('./dock')
const { bridgeSnapshot, handleDisplay } = await import('./bridge')
const { closeAllTabs, getApp, openFile, setNoteDirty, setRoot, setTabNotice } = await import('./store')

const AREA = { left: 100, top: 50, width: 400, height: 200 }
const FILE = '/a/one.ts'

interface FakePanel {
  id: string
  params?: Record<string, unknown>
  position?: unknown
  api: { isVisible: boolean; setActive: () => void }
}
let panels: FakePanel[]
const splits = () => panels.filter((p) => p.id.startsWith('split:'))
const snapSplits = () => bridgeSnapshot(false).panes.filter((p) => p.kind === 'split').map((p) => [p.path, p.openedBy])

beforeEach(async () => {
  panels = []
  const dock = {
    panels,
    getPanel: (id: string) => panels.find((p) => p.id === id),
    addPanel: (o: Omit<FakePanel, 'api'>) => void panels.push({ ...o, api: { isVisible: true, setActive: () => undefined } }),
    removePanel: (p: FakePanel) => void panels.splice(panels.indexOf(p), 1),
  }
  dock.addPanel({ id: 'viewer' })
  setDock(dock as unknown as DockviewApi)
  await setRoot('/a')
  setTabNotice(null)
})

describe('where a dragged tab splits the preview', () => {
  it.each([
    ['near the right edge', 480, 100, 'right'],
    ['near the bottom edge', 200, 240, 'below'],
    ['just inside the right half', 310, 100, 'right'],
    ['just inside the bottom half', 150, 160, 'below'],
    ['the corner, nearer the right edge', 499, 230, 'right'],
    ['the middle left', 150, 100, null],
    ['on the tab strip', 480, 40, null],
    ['right of the preview', 520, 100, null],
    ['under the preview', 200, 260, null],
  ])('%s', (_what, x, y, zone) => {
    expect(splitZone(x, y, AREA)).toBe(zone)
  })

  it('is nowhere in a preview with no size', () => {
    expect(splitZone(0, 0, { left: 0, top: 0, width: 0, height: 0 })).toBeNull()
  })

  it('marks the half the new pane takes', () => {
    expect(zoneBox('right', AREA)).toEqual({ left: 300, top: 50, width: 200, height: 200 })
    expect(zoneBox('below', AREA)).toEqual({ left: 100, top: 150, width: 400, height: 100 })
  })
})

describe('a tab the owner dropped', () => {
  it('opens beside the preview as the owner\'s pane, once per file', () => {
    splitTab(FILE, 'below')
    splitTab(FILE, 'right')
    expect(splits()).toHaveLength(1)
    expect(splits()[0]).toMatchObject({ params: { path: FILE, owner: true }, position: { referencePanel: 'viewer', direction: 'below' } })
    expect(isAiSplit(splits()[0] as never)).toBe(false)
    expect(snapSplits()).toEqual([[FILE, 'user']])
  })

  it('is not closed by the AI, whose own split still is', () => {
    splitTab(FILE, 'right')
    handleDisplay({ action: 'split', path: '/a/two.ts', direction: 'right' })
    expect(snapSplits()).toEqual([[FILE, 'user'], ['/a/two.ts', 'ai']])
    handleDisplay({ action: 'close', path: FILE })
    handleDisplay({ action: 'close', path: '/a/two.ts' })
    expect(snapSplits()).toEqual([[FILE, 'user']])
  })

  it('stays the owner\'s when the AI asks to split the same file', () => {
    splitTab(FILE, 'right')
    handleDisplay({ action: 'split', path: FILE, direction: 'right' })
    expect(snapSplits()).toEqual([[FILE, 'user']])
  })

  it('says so at the most split panes', () => {
    for (const n of [1, 2, 3, 4]) splitTab(`/a/${n}.ts`, 'right')
    expect(splits()).toHaveLength(3)
    expect(getApp().tabNotice).toContain('at most 3 split panes')
  })
})

describe('a tab moved to a split', () => {
  const tabs = () => getApp().tabs.tabs.map((t) => t.path)
  beforeEach(() => {
    closeAllTabs()
    openFile(FILE, true)
  })

  it('leaves the preview, also when a split already shows the file', async () => {
    splitTab(FILE, 'right')
    expect(await moveTabToSplit(FILE, 'right')).toBe(true)
    expect(splits()).toHaveLength(1)
    expect(tabs()).toEqual([])
  })

  it('keeps its tab when there is no room for another split', async () => {
    for (const n of [1, 2, 3]) splitTab(`/a/${n}.ts`, 'right')
    expect(await moveTabToSplit(FILE, 'right')).toBe(false)
    expect(tabs()).toEqual([FILE])
  })

  it('keeps its tab when its unsaved text cannot be saved', async () => {
    const notes = await import('./noteSaver')
    vi.spyOn(notes, 'unsavedNotes').mockReturnValue([FILE])
    vi.spyOn(notes, 'flushNotes').mockResolvedValue([FILE])
    expect(await moveTabToSplit(FILE, 'right')).toBe(false)
    vi.restoreAllMocks()
    expect(splits()).toEqual([])
    expect(tabs()).toEqual([FILE])
    expect(getApp().tabNotice).toContain('could not be saved')
  })
})

describe('a split pane\'s tab dragged by the owner', () => {
  const STRIP = { left: 100, right: 500, top: 50, bottom: 80 }
  const active = vi.fn()
  const tabs = () => getApp().tabs.tabs.map((t) => t.path)

  /** Drops the tab of `panelId` on the group holding `onto`; true when Margin took the drop over from dockview. */
  const drop = (panelId: string | null, onto: string[], over: { position?: string; kind?: string; y?: number; from?: string; holds?: string[] } = {}) => {
    let handler: (e: unknown) => void = () => undefined
    const api = {
      onWillDrop: (f: typeof handler) => ((handler = f), { dispose: () => undefined }),
      getGroup: () => ({ panels: (over.holds ?? []).map((id) => ({ id })) }),
      getPanel: (id: string) => {
        const p = panels.find((x) => x.id === id)
        return p && { ...p, api: { close: () => void panels.splice(panels.indexOf(p), 1), setActive: () => active(id) } }
      },
    }
    bindTabReturn(api as unknown as DockviewApi)
    const preventDefault = vi.fn()
    handler({
      kind: over.kind ?? 'content',
      position: over.position ?? 'center',
      nativeEvent: { clientX: 200, clientY: over.y ?? 300 },
      group: {
        id: 'target',
        panels: onto.map((id) => ({ id })),
        element: { querySelector: () => (onto.includes('viewer') ? { getBoundingClientRect: () => STRIP } : null) },
      },
      getData: () => ({ panelId, groupId: over.from ?? 'source' }),
      preventDefault,
    })
    return preventDefault.mock.calls.length === 1
  }

  beforeEach(() => {
    closeAllTabs()
    active.mockClear()
    splitTab(FILE, 'right')
  })

  it.each([
    ['the middle of the preview', {}],
    ['the Preview tab', { kind: 'tab' }],
    ['the file tab strip, though dockview calls that the top edge', { position: 'top', y: 60 }],
    ['the pinned bar just above the file tabs', { position: 'top', y: 35 }],
  ])('dropped on %s becomes a file tab again', (_where, over) => {
    expect(drop('split:1', ['viewer'], over)).toBe(true)
    expect(splits()).toEqual([])
    expect(tabs()).toEqual([FILE])
    expect(getApp().tabs.active).toBe(FILE)
    expect(active).toHaveBeenCalledWith('viewer')
  })

  it('shows the tab the file still has in the preview, without a second one', () => {
    openFile(FILE, true)
    openFile('/a/two.ts', true)
    drop('split:1', ['viewer'])
    expect(tabs()).toEqual([FILE, '/a/two.ts'])
    expect(getApp().tabs.active).toBe(FILE)
  })

  it.each([
    ['another split pane', 'split:1', ['split:2'], {}],
    ['an edge of the preview', 'split:1', ['viewer'], { position: 'right' }],
    ['its place among the tabs of one group', 'split:1', ['viewer', 'split:1'], { kind: 'tab', from: 'target' }],
  ])('is left to dockview to move to %s', (_where, id, onto, over) => {
    expect(drop(id, onto, over)).toBe(false)
    expect(splits()).toHaveLength(1)
    expect(tabs()).toEqual([])
  })

  it('comes back too when dragged by the empty bar beside its tab, which dockview reports as the whole group', () => {
    expect(drop(null, ['viewer'], { position: 'top', y: 60, holds: ['split:1'] })).toBe(true)
    expect(splits()).toEqual([])
    expect(tabs()).toEqual([FILE])
  })

  it('leaves other panes and groups of several panes to dockview', () => {
    expect(drop('git', ['viewer'])).toBe(false)
    expect(drop(null, ['viewer'], { holds: ['git'] })).toBe(false)
    expect(drop(null, ['viewer'], { holds: ['split:1', 'git'] })).toBe(false)
    expect(splits()).toHaveLength(1)
  })

  it('stays open when the tab cap refuses the file', () => {
    for (let i = 0; i < 20; i++) {
      openFile(`/a/d${i}.md`, true)
      setNoteDirty(`/a/d${i}.md`, true)
    }
    expect(drop('split:1', ['viewer'])).toBe(true)
    expect(splits()).toHaveLength(1)
    expect(getApp().tabNotice).not.toBeNull()
    for (let i = 0; i < 20; i++) setNoteDirty(`/a/d${i}.md`, false)
  })
})
