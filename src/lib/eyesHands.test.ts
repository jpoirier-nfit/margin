import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => repo.root,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
const repo = vi.hoisted(() => ({ root: null as string | null }))
const notes = vi.hoisted(() => ({ unsaved: [] as string[] }))
vi.mock('./noteSaver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./noteSaver')>()),
  unsavedNotes: () => notes.unsaved,
  flushNotes: async () => [],
}))
const tauri = vi.hoisted(() => ({
  invoked: [] as { cmd: string; args: unknown }[],
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: unknown) => {
    tauri.invoked.push({ cmd, args })
    return null
  },
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, h: (e: { payload: unknown }) => void) => {
    tauri.handlers.set(name, h)
    return () => tauri.handlers.delete(name)
  },
}))
const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})

let s: typeof import('./store')
let b: typeof import('./bridge')
let p: typeof import('./presence')
let g: typeof import('./gitStore')
let d: typeof import('./dock')
let sel: typeof import('./selection')
let perf = 0

const NOTE = '/a/notes/plan.md'
const CODE = '/a/src/main.ts'
const OTHER = '/a/src/other.ts'

interface FakePanel {
  id: string
  params?: Record<string, unknown>
  options: Record<string, unknown>
  api: { isVisible: boolean; setActive: () => void }
}

/** A dock with the default panes; records what is added and keeps an active panel like dockview. */
function fakeDock() {
  const dock = {
    panels: [] as FakePanel[],
    activePanel: undefined as FakePanel | undefined,
    getPanel: (id: string) => dock.panels.find((x) => x.id === id),
    addPanel: (o: { id: string; params?: Record<string, unknown>; inactive?: boolean }) => {
      const panel: FakePanel = { id: o.id, params: o.params, options: o, api: { isVisible: true, setActive: () => (dock.activePanel = panel) } }
      dock.panels.push(panel)
      if (!o.inactive) dock.activePanel = panel
      return panel
    },
    removePanel: (x: FakePanel) => void dock.panels.splice(dock.panels.indexOf(x), 1),
  }
  for (const id of ['tree', 'viewer', 'recent', 'changes']) dock.addPanel({ id })
  dock.activePanel = dock.getPanel('viewer')
  return dock
}
let dock: ReturnType<typeof fakeDock>

const tab = (path: string) => s.getApp().tabs.tabs.find((t) => t.path === path)
const snapTab = (path: string) => b.bridgeSnapshot(false).tabs.find((t) => t.path === path)
const splits = () => dock.panels.filter((x) => x.id.startsWith('split:'))
const lastCall = (secsAgo: number) =>
  p.noteActivity({ lastCall: 'margin_open_file', lastAtMs: 1, ageMs: secsAgo * 1000, calls: 1, activeSecs: 60, connectedSecs: 300 })

/** The owner is typing in NOTE: it is shown, in the editor and has unsaved edits. */
function typingInNote() {
  s.openFile(NOTE, true)
  s.setEditPath(NOTE)
  s.setNoteDirty(NOTE, true)
}

beforeEach(async () => {
  perf = 7_000_000
  vi.spyOn(performance, 'now').mockImplementation(() => perf)
  storage.clear()
  notes.unsaved = []
  repo.root = null
  tauri.invoked = []
  tauri.handlers.clear()
  vi.resetModules()
  s = await import('./store')
  b = await import('./bridge')
  p = await import('./presence')
  g = await import('./gitStore')
  d = await import('./dock')
  sel = await import('./selection')
  dock = fakeDock()
  d.setDock(dock as unknown as DockviewApi)
  await s.setRoot('/a')
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the selection the bridge reads', () => {
  it('counts 1-based lines from the text before it, and none where the view has no lines', () => {
    expect(sel.buildSelection(CODE, 'one\ntwo\n', 'three\nfour')).toEqual({ path: CODE, startLine: 3, endLine: 4, text: 'three\nfour' })
    expect(sel.buildSelection(CODE, '', 'whole line\n')).toMatchObject({ startLine: 1, endLine: 1 })
    expect(sel.buildSelection(CODE, null, 'rendered')).toMatchObject({ startLine: null, endLine: null })
    expect(sel.buildSelection(CODE, 'x', '')).toBeNull()
  })

  it('sends at most one character past the backend cap, never half a surrogate pair', () => {
    const long = sel.buildSelection(CODE, null, 'x'.repeat(50_000))!
    expect(long.text.length).toBe(sel.SELECTION_SEND_CHARS)
    expect(sel.SELECTION_SEND_CHARS).toBe(8 * 1024 + 1)
    const emoji = sel.buildSelection(CODE, null, 'a' + '\u{1F600}'.repeat(10_000))!
    expect(emoji.text.length).toBeLessThanOrEqual(sel.SELECTION_SEND_CHARS)
    expect(/[\uD800-\uDBFF]$/.test(emoji.text)).toBe(false)
  })

  it('updates, reaches the backend once it settles, and is never stored', () => {
    vi.useFakeTimers()
    s.openFile(CODE, true)
    sel.noteSelection(sel.buildSelection(CODE, 'a\n', 'secret selection'))
    sel.noteSelection(sel.buildSelection(CODE, 'a\nb\n', 'second selection'))
    expect(sel.getViewerSelection()).toMatchObject({ startLine: 3, text: 'second selection' })
    vi.advanceTimersByTime(200)
    const sent = tauri.invoked.filter((c) => c.cmd === 'bridge_report_selection')
    expect(sent).toEqual([{ cmd: 'bridge_report_selection', args: { selection: { path: CODE, startLine: 3, endLine: 3, text: 'second selection' } } }])
    expect([...storage.values()].some((v) => v.includes('selection'))).toBe(false)
  })

  it('is cleared when the owner switches to another file or closes its tab, and kept while a split pane shows it', async () => {
    vi.useFakeTimers()
    const stop = b.startBridge(s.subscribe)
    s.openFile(CODE, true)
    s.openFile(OTHER, true)
    s.openFile(CODE)
    sel.noteSelection(sel.buildSelection(CODE, '', 'x'))
    s.openFile(OTHER)
    expect(sel.getViewerSelection()).toBeNull()

    s.openFile(CODE)
    sel.noteSelection(sel.buildSelection(CODE, '', 'x'))
    await s.closeFileTab(CODE)
    expect(sel.getViewerSelection()).toBeNull()

    d.openSplitPane(CODE, 'right', false)
    sel.noteSelection(sel.buildSelection(CODE, '', 'x'))
    s.openFile(OTHER)
    expect(sel.getViewerSelection()?.path).toBe(CODE)
    d.closeSplitPanes(CODE)
    s.openFile(NOTE)
    expect(sel.getViewerSelection()).toBeNull()
    vi.advanceTimersByTime(200)
    const last = tauri.invoked.filter((c) => c.cmd === 'bridge_report_selection').pop()
    expect(last?.args).toEqual({ selection: null })
    stop()
  })
})

describe('the panes and tabs the bridge reads', () => {
  it('marks who opened each tab, which one is focused, and AI tabs the owner hid', async () => {
    s.openFile(CODE, true)
    b.handleDisplay({ action: 'open', path: NOTE })
    b.handleDisplay({ action: 'open', path: OTHER })
    expect(snapTab(CODE)).toEqual({ path: CODE, kind: 'file', openedBy: 'user', focused: false, visible: false, hidden: false })
    expect(snapTab(OTHER)).toEqual({ path: OTHER, kind: 'file', openedBy: 'ai', focused: true, visible: true, hidden: false })
    expect(snapTab(NOTE)?.kind).toBe('note')

    lastCall(1)
    await s.closeFileTab(OTHER)
    expect(snapTab(OTHER)).toMatchObject({ openedBy: 'ai', hidden: true, visible: false, focused: false })
    s.pin(NOTE)
    expect(snapTab(NOTE)?.openedBy).toBe('user')

    dock.activePanel = dock.getPanel('recent')
    const snap = b.bridgeSnapshot(false)
    expect(snap.focusedPane).toBe('recent')
    expect(snap.tabs.every((t) => !t.focused)).toBe(true)
    expect(snap.panes.map((x) => [x.id, x.kind, x.openedBy])).toEqual([
      ['tree', 'files', 'user'], ['viewer', 'preview', 'user'], ['recent', 'recent', 'user'], ['changes', 'changes', 'user'],
    ])
    expect(snap.splitCap).toBe(3)
  })

  it('lists split panes as the AI\'s with their file', () => {
    b.handleDisplay({ action: 'split', path: CODE, direction: 'below' })
    const pane = b.bridgeSnapshot(false).panes.find((x) => x.kind === 'split')
    expect(pane).toEqual({ id: 'split:1', kind: 'split', path: CODE, openedBy: 'ai', focused: true, visible: true })
  })

  it('reports the note being typed in and its unsaved edits', () => {
    typingInNote()
    const snap = b.bridgeSnapshot(false)
    expect([snap.editingUnsaved, snap.dirtyNotes, snap.dirty]).toEqual([true, [NOTE], true])
    s.setNoteDirty(NOTE, false)
    expect(b.bridgeSnapshot(false).editingUnsaved).toBe(false)
    expect(b.bridgeSnapshot(true)).toMatchObject({ editingUnsaved: true, dirtyNotes: [NOTE] })
  })
})

describe('the display actions', () => {
  it('split opens an AI pane beside the preview, shows a file already split again, and stops at the cap', () => {
    b.handleDisplay({ action: 'split', path: CODE, direction: 'right' })
    expect(splits()[0].options).toMatchObject({ id: 'split:1', component: 'split', params: { path: CODE }, position: { referencePanel: 'viewer', direction: 'right' }, inactive: false })
    b.handleDisplay({ action: 'split', path: CODE, direction: 'below' })
    expect(splits()).toHaveLength(1)
    b.handleDisplay({ action: 'split', path: OTHER, direction: 'below' })
    b.handleDisplay({ action: 'split', path: NOTE, direction: 'right' })
    expect(splits().map((x) => x.id)).toEqual(['split:1', 'split:2', 'split:3'])
    b.handleDisplay({ action: 'split', path: '/a/fourth.ts', direction: 'right' })
    expect(splits()).toHaveLength(3)
    expect(s.getApp().tabNotice).toContain('at most 3')
    expect(s.getApp().tabs.tabs).toEqual([])
  })

  it('diff opens the file in an AI tab on its diff tab', () => {
    b.handleDisplay({ action: 'diff', path: CODE })
    expect(tab(CODE)).toEqual({ path: CODE, permanent: true, source: 'claude' })
    expect(s.getApp().selected).toBe(CODE)
    expect([g.getGit().viewMode, g.getGit().viewPath]).toEqual(['diff', CODE])
    expect(snapTab(CODE)?.kind).toBe('diff')
  })

  it('diff with a base sets the Changes pane\'s compare base, which the bridge then reports', async () => {
    storage.set('margin.git.v1', JSON.stringify({ selections: { '/a': { base: { kind: 'rev', value: 'main' }, compare: { kind: 'worktree' }, mode: 'since_fork' } } }))
    repo.root = '/a'
    vi.resetModules()
    s = await import('./store')
    b = await import('./bridge')
    g = await import('./gitStore')
    await s.setRoot('/a')
    await s.updateRepo(true)
    expect(b.bridgeSnapshot(false).gitView).toEqual({ repo: '/a', base: 'main', compare: 'worktree', mode: 'since_fork', diffFile: null })
    b.handleDisplay({ action: 'diff', path: CODE, base: 'release/2' })
    expect(b.bridgeSnapshot(false).gitView).toEqual({ repo: '/a', base: 'release/2', compare: 'worktree', mode: 'since_fork', diffFile: CODE })
  })

  it('open in the background while the owner types in an unsaved note: the note stays in front and in the editor', () => {
    typingInNote()
    for (const action of ['open', 'diff'] as const) b.handleDisplay({ action, path: action === 'open' ? CODE : OTHER })
    b.handleDisplay({ action: 'split', path: CODE, direction: 'right' })
    const app = s.getApp()
    expect([app.selected, app.tabs.active, app.editPath]).toEqual([NOTE, NOTE, NOTE])
    expect(tab(CODE)).toEqual({ path: CODE, permanent: true, source: 'claude' })
    expect(tab(OTHER)?.source).toBe('claude')
    expect(splits()[0].options.inactive).toBe(true)
    expect(dock.activePanel?.id).toBe('viewer')
    expect(app.expanded).not.toContain('/a/src')
  })

  it('open comes to the front when the note being edited has no unsaved edits', () => {
    s.openFile(NOTE, true)
    s.setEditPath(NOTE)
    b.handleDisplay({ action: 'open', path: CODE })
    expect(s.getApp().selected).toBe(CODE)
    expect(s.getApp().expanded).toContain('/a/src')
  })

  it('a background request from the backend stays in the background', () => {
    s.openFile(OTHER, true)
    b.handleDisplay({ action: 'open', path: CODE, background: true })
    expect(s.getApp().selected).toBe(OTHER)
    expect(tab(CODE)?.source).toBe('claude')
  })

  it('close closes only what the AI opened, never a tab the owner opened or pinned or a note with unsaved edits', () => {
    s.openFile(OTHER, true)
    b.handleDisplay({ action: 'open', path: CODE })
    b.handleDisplay({ action: 'open', path: NOTE })
    b.handleDisplay({ action: 'split', path: OTHER, direction: 'right' })

    b.handleDisplay({ action: 'close', path: OTHER })
    expect(tab(OTHER)).toEqual({ path: OTHER, permanent: true })
    expect(splits()).toEqual([])

    s.setNoteDirty(NOTE, true)
    expect(s.closeAiTab(NOTE)).toBe('unsaved')
    b.handleDisplay({ action: 'close', path: NOTE })
    expect(tab(NOTE)).toBeDefined()
    s.setNoteDirty(NOTE, false)
    notes.unsaved = [NOTE]
    expect(s.closeAiTab(NOTE)).toBe('unsaved')
    notes.unsaved = []

    b.handleDisplay({ action: 'open', path: '/a/pinned.ts' })
    s.pin('/a/pinned.ts')
    expect(s.closeAiTab('/a/pinned.ts')).toBe('not-ai')
    expect(s.closeAiTab('/a/none.ts')).toBe('none')

    s.pin('/a/pinned-first.ts')
    b.handleDisplay({ action: 'open', path: '/a/pinned-first.ts' })
    expect(snapTab('/a/pinned-first.ts')?.openedBy).toBe('user')
    expect(s.closeAiTab('/a/pinned-first.ts')).toBe('not-ai')

    b.handleDisplay({ action: 'close', path: CODE })
    expect(tab(CODE)).toBeUndefined()
    expect(s.closeAiTab(NOTE)).toBe('closed')
  })

  it('close also closes a hidden AI tab even while the AI is active', async () => {
    b.handleDisplay({ action: 'open', path: CODE })
    lastCall(0)
    await s.closeFileTab(CODE)
    expect(tab(CODE)?.hidden).toBe(true)
    b.handleDisplay({ action: 'close', path: CODE })
    expect(tab(CODE)).toBeUndefined()
  })

  it('ignores a path outside the open folder or a malformed request', () => {
    b.handleDisplay({ action: 'open', path: '/etc/hosts' })
    b.handleDisplay({ action: 'split', path: '/b/x.ts', direction: 'right' })
    b.handleDisplay({ action: 'open', path: '/ab/x.ts' })
    b.handleDisplay({ action: 'open', path: 42 } as unknown as import('./bridge').DisplayRequest)
    expect(s.getApp().tabs.tabs).toEqual([])
    expect(splits()).toEqual([])
  })

  it('arrive through the bridge-open event, the old payload with a path only included', async () => {
    const stop = b.startBridge(s.subscribe)
    await vi.waitFor(() => expect(tauri.handlers.has('bridge-open')).toBe(true))
    tauri.handlers.get('bridge-open')!({ payload: { path: CODE } })
    tauri.handlers.get('bridge-open')!({ payload: { action: 'split', path: OTHER, direction: 'below', background: false } })
    expect(tab(CODE)?.source).toBe('claude')
    expect(splits()[0].options.position).toEqual({ referencePanel: 'viewer', direction: 'below' })
    stop()
  })
})
