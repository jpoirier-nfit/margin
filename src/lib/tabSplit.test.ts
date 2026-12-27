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

const { splitTab, splitZone, zoneBox } = await import('./tabSplit')
const { isAiSplit, setDock } = await import('./dock')
const { bridgeSnapshot, handleDisplay } = await import('./bridge')
const { getApp, setRoot, setTabNotice } = await import('./store')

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
