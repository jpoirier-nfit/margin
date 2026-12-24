import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async (path: string) => repo.roots.find((r) => path === r || path.startsWith(`${r}/`)) ?? null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
const repo = vi.hoisted(() => ({ roots: [] as string[] }))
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
  api: { isVisible: boolean; setActive: () => void; setSize: () => void }
}

/** A dock with the default panes; records what is added and keeps an active panel like dockview. */
function fakeDock() {
  const dock = {
    panels: [] as FakePanel[],
    activePanel: undefined as FakePanel | undefined,
    getPanel: (id: string) => dock.panels.find((x) => x.id === id),
    addPanel: (o: { id: string; params?: Record<string, unknown>; inactive?: boolean }) => {
      const panel: FakePanel = { id: o.id, params: o.params, options: o, api: { isVisible: true, setActive: () => (dock.activePanel = panel), setSize: () => {} } }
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
  repo.roots = []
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

  it('reports the note in the editor, saved or not, and its unsaved edits', () => {
    typingInNote()
    const snap = b.bridgeSnapshot(false)
    expect([snap.editingNote, snap.dirtyNotes, snap.dirty, snap.tabCap]).toEqual([true, [NOTE], true, 20])
    s.setNoteDirty(NOTE, false)
    expect(b.bridgeSnapshot(false)).toMatchObject({ editingNote: true, dirtyNotes: [] })
    expect(b.bridgeSnapshot(true)).toMatchObject({ editingNote: true, dirtyNotes: [NOTE] })
    s.setEditPath(null)
    expect(b.bridgeSnapshot(false).editingNote).toBe(false)
  })
})

describe('panes hidden from the View menu', () => {
  const shown = (id: string) => dock.getPanel(id) !== undefined

  it('every pane the menu lists hides and shows again', () => {
    for (const id of ['tree', 'viewer', 'recent', 'git', 'changes']) {
      const before = shown(id)
      d.togglePane(id)
      expect([id, shown(id)]).toEqual([id, !before])
      d.togglePane(id)
      expect([id, shown(id)]).toEqual([id, before])
    }
  })

  it('all of them can be hidden at once and still come back', () => {
    for (const id of ['tree', 'viewer', 'recent', 'changes']) d.togglePane(id)
    expect(dock.panels).toEqual([])
    d.togglePane('viewer')
    d.togglePane('tree')
    expect(dock.getPanel('tree')!.options.position).toEqual({ referencePanel: 'viewer', direction: 'left' })
  })

  it('hiding the preview and Files leaves the tabs, the edited note, its unsaved mark and the open folders alone', () => {
    s.openDir('/a/src')
    s.openFile(CODE, true)
    typingInNote()
    const before = s.getApp()
    d.togglePane('viewer')
    d.togglePane('tree')
    expect(s.getApp()).toBe(before)
  })

  it('hiding the active files view hands over to one that is still open', () => {
    d.addFilesPane('/a/b')
    s.activatePane('tree')
    d.togglePane('tree')
    expect(s.getApp().activePane).toBe('tree:2')
    d.togglePane('tree')
    expect(s.paneView(s.getApp(), 'tree').root).toBe('/a')
  })

  it.each([
    ['open', { action: 'open', path: CODE }],
    ['the old payload with a path only', { path: CODE }],
    ['diff', { action: 'diff', path: CODE, repo: '/a' }],
  ] as const)('an AI %s brings the preview back in front with the file', (_what, req) => {
    d.togglePane('viewer')
    b.handleDisplay(req)
    expect(dock.activePanel?.id).toBe('viewer')
    expect(s.getApp().selected).toBe(CODE)
    expect(dock.panels.filter((x) => x.id === 'viewer')).toHaveLength(1)
  })

  it('an AI split brings the preview back and opens beside it, in front', () => {
    d.togglePane('viewer')
    b.handleDisplay({ action: 'split', path: CODE, direction: 'below' })
    expect(shown('viewer')).toBe(true)
    expect(splits()[0].options.position).toEqual({ referencePanel: 'viewer', direction: 'below' })
    expect(dock.activePanel?.id).toBe('split:1')
  })

  it('a note left in the editor of a hidden preview does not hold the AI\'s file back', () => {
    typingInNote()
    d.togglePane('viewer')
    expect(b.bridgeSnapshot(false)).toMatchObject({ editingNote: false, dirtyNotes: [NOTE] })
    b.handleDisplay({ action: 'open', path: CODE })
    expect(s.getApp().selected).toBe(CODE)
    expect(tab(NOTE)).toBeDefined()
    expect(s.getApp().dirtyNotes).toEqual([NOTE])
  })

  it('a background request shows the preview without taking the front', () => {
    d.togglePane('viewer')
    dock.activePanel = dock.getPanel('recent')
    b.handleDisplay({ action: 'open', path: CODE, background: true })
    expect(shown('viewer')).toBe(true)
    expect(dock.activePanel?.id).toBe('recent')
  })

  it('close, an update check and refused requests leave the preview hidden', () => {
    d.togglePane('viewer')
    b.handleDisplay({ action: 'close', path: CODE })
    b.handleDisplay({ action: 'check_update' })
    b.handleDisplay({ action: 'open', path: '/etc/hosts' })
    b.handleDisplay({ action: 'diff', path: CODE, repo: '/a/other' })
    expect(shown('viewer')).toBe(false)
  })

  it('App.tsx lists every pane as a toggle, none of them disabled', async () => {
    const app = (await import('../App.tsx?raw')).default
    expect(app).toContain('onClick={() => togglePane(id)}')
    expect(app).not.toContain('Always open')
    expect(app).not.toContain('disabled=')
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
    b.handleDisplay({ action: 'diff', path: CODE, repo: '/a' })
    expect(tab(CODE)).toEqual({ path: CODE, permanent: true, source: 'claude' })
    expect(s.getApp().selected).toBe(CODE)
    expect([g.getGit().viewMode, g.getGit().viewPath]).toEqual(['diff', CODE])
    expect(snapTab(CODE)?.kind).toBe('diff')
  })

  it('diff with a base shows that base on the diff tab of the file\'s own repository and leaves every saved comparison alone', async () => {
    const saved = JSON.stringify({ selections: { '/a/r1': { base: { kind: 'rev', value: 'main' }, compare: { kind: 'worktree' }, mode: 'since_fork' } } })
    storage.set('margin.git.v1', saved)
    repo.roots = ['/a/r1', '/a/r2']
    vi.resetModules()
    s = await import('./store')
    b = await import('./bridge')
    g = await import('./gitStore')
    d = await import('./dock')
    d.setDock(dock as unknown as DockviewApi)
    await s.setRoot('/a')
    s.openFile('/a/r1/x.ts', true)
    await s.updateRepo(true)
    expect(s.getApp().repo).toBe('/a/r1')
    const before = JSON.stringify(g.getGit().selections)

    b.handleDisplay({ action: 'diff', path: '/a/r2/y.ts', repo: '/a/r2', base: 'v9' })
    expect(g.getGit().aiDiff).toEqual({ path: '/a/r2/y.ts', repo: '/a/r2', base: 'v9' })
    expect([g.getGit().viewMode, g.getGit().viewPath]).toEqual(['diff', '/a/r2/y.ts'])
    await s.updateRepo(true)
    expect(JSON.stringify(g.getGit().selections)).toBe(before)
    expect(storage.get('margin.git.v1')).not.toContain('v9')
    expect(g.getGit().selections['/a/r2']).toBeUndefined()

    b.handleDisplay({ action: 'diff', path: '/a/r2/y.ts', repo: '/a/r2' })
    expect(g.getGit().aiDiff).toBeNull()
  })

  it('the owner driving the diff view drops the AI base: the Changes list, File or Diff, or another diff tab', () => {
    const aiBase = () => {
      b.handleDisplay({ action: 'diff', path: CODE, repo: '/a', base: 'v9' })
      expect(g.getGit().aiDiff).toEqual({ path: CODE, repo: '/a', base: 'v9' })
    }
    aiBase()
    g.openDiff(CODE, true)
    expect(g.getGit().aiDiff).toBeNull()
    expect([g.getGit().viewMode, g.getGit().viewPath]).toEqual(['diff', CODE])
    aiBase()
    g.setViewMode('file')
    expect(g.getGit().aiDiff).toBeNull()
    aiBase()
    g.showDiff(OTHER)
    expect(g.getGit().aiDiff).toBeNull()
  })

  it('the AI base goes when its tab closes or the owner hides it', async () => {
    vi.useFakeTimers()
    const stop = b.startBridge(s.subscribe)
    b.handleDisplay({ action: 'diff', path: CODE, repo: '/a', base: 'v9' })
    s.openFile(OTHER, true)
    expect(g.getGit().aiDiff?.path).toBe(CODE)
    lastCall(0)
    await s.closeFileTab(CODE)
    expect(tab(CODE)?.hidden).toBe(true)
    expect(g.getGit().aiDiff).toBeNull()

    b.handleDisplay({ action: 'diff', path: NOTE, repo: '/a', base: 'v9' })
    s.openFile(CODE, true)
    expect(g.getGit().aiDiff?.path).toBe(NOTE)
    b.handleDisplay({ action: 'close', path: NOTE })
    expect(tab(NOTE)).toBeUndefined()
    expect(g.getGit().aiDiff).toBeNull()
    stop()
  })

  it('an AI base shows a media file as binary and a text file as text', () => {
    expect(g.aiDiffFile({ path: '/a/r/img/logo.png', repo: '/a/r', base: 'v9' })).toEqual({
      path: 'img/logo.png', old_path: null, status: 'modified', added: null, deleted: null, binary: true,
    })
    expect(g.aiDiffFile({ path: '/a/r/src/x.ts', repo: '/a/r', base: 'v9' })).toMatchObject({ path: 'src/x.ts', binary: false })
  })

  it('diff is ignored unless the file is inside the repository it names and the open folder', () => {
    b.handleDisplay({ action: 'diff', path: CODE, repo: '/a/other' })
    b.handleDisplay({ action: 'diff', path: CODE })
    b.handleDisplay({ action: 'diff', path: '/b/x.ts', repo: '/b' })
    expect(s.getApp().tabs.tabs).toEqual([])
    expect(g.getGit().viewMode).toBe('file')
  })

  it('open in the background while the owner types in an unsaved note: the note stays in front and in the editor', () => {
    typingInNote()
    for (const action of ['open', 'diff'] as const) b.handleDisplay({ action, path: action === 'open' ? CODE : OTHER, repo: '/a' })
    b.handleDisplay({ action: 'split', path: CODE, direction: 'right' })
    const app = s.getApp()
    expect([app.selected, app.tabs.active, app.editPath]).toEqual([NOTE, NOTE, NOTE])
    expect(tab(CODE)).toEqual({ path: CODE, permanent: true, source: 'claude' })
    expect(tab(OTHER)?.source).toBe('claude')
    expect(splits()[0].options.inactive).toBe(true)
    expect(dock.activePanel?.id).toBe('viewer')
    expect(app.expanded).not.toContain('/a/src')
  })

  it('stays in the background after autosave, while the note is still in the editor, and comes to the front after Done', () => {
    typingInNote()
    s.setNoteDirty(NOTE, false)
    b.handleDisplay({ action: 'open', path: CODE })
    expect(s.getApp().selected).toBe(NOTE)
    s.setEditPath(null)
    b.handleDisplay({ action: 'open', path: OTHER })
    expect(s.getApp().selected).toBe(OTHER)
    expect(s.getApp().expanded).not.toContain('/a/src') // the front open leaves the tree's folders alone too
  })

  it('at the tab cap an AI open never closes the owner\'s tabs: it is refused with a notice', () => {
    for (let i = 0; i < 20; i++) s.openFile(`/a/user${i}.ts`, true)
    const before = s.getApp().tabs.tabs.map((t) => t.path)
    b.handleDisplay({ action: 'open', path: CODE })
    expect(s.getApp().tabs.tabs.map((t) => t.path)).toEqual(before)
    expect(s.getApp().tabNotice).toContain('your tabs fill every place')
    typingInNote()
    b.handleDisplay({ action: 'diff', path: OTHER, repo: '/a' })
    expect(tab(OTHER)).toBeUndefined()
    expect(g.getGit().viewMode).toBe('file')
    expect(s.getApp().tabs.tabs).toHaveLength(20)
  })

  it('at the tab cap an AI open replaces the oldest tab the AI opened', () => {
    b.handleDisplay({ action: 'open', path: '/a/ai-old.ts' })
    for (let i = 0; i < 19; i++) s.openFile(`/a/user${i}.ts`, true)
    b.handleDisplay({ action: 'open', path: CODE })
    expect(tab('/a/ai-old.ts')).toBeUndefined()
    expect(tab(CODE)?.source).toBe('claude')
    expect(s.getApp().tabs.tabs.filter((t) => t.source !== 'claude')).toHaveLength(19)
    expect(s.getApp().tabNotice).toContain('ai-old.ts')
  })

  it('a file the owner opens deliberately becomes theirs, by a double click on its tab too', () => {
    b.handleDisplay({ action: 'open', path: CODE })
    b.handleDisplay({ action: 'open', path: OTHER })
    s.openFile(CODE)
    expect(tab(CODE)?.source).toBe('claude')
    s.openFile(CODE, true)
    expect(tab(CODE)).toEqual({ path: CODE, permanent: true })
    expect(s.closeAiTab(CODE)).toBe('not-ai')
    s.claimFileTab(OTHER)
    expect(tab(OTHER)).toEqual({ path: OTHER, permanent: true })
    b.handleDisplay({ action: 'open', path: OTHER })
    expect(tab(OTHER)?.source).toBeUndefined()
  })

  it('close of one split pane leaves the others, and a restored layout is cut to the split cap', () => {
    for (const path of [CODE, OTHER]) b.handleDisplay({ action: 'split', path, direction: 'right' })
    b.handleDisplay({ action: 'close', path: CODE })
    expect(splits().map((x) => x.params?.path)).toEqual([OTHER])
    for (let i = 0; i < 4; i++) dock.addPanel({ id: `split:${10 + i}`, params: { path: `/a/s${i}.ts` } })
    d.capSplitPanes(dock as unknown as DockviewApi)
    expect(splits().map((x) => x.id)).toEqual(['split:2', 'split:10', 'split:11'])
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

  it('close never closes the note the owner has in the editor, but closes the AI\'s split pane of it', () => {
    b.handleDisplay({ action: 'open', path: NOTE })
    b.handleDisplay({ action: 'split', path: NOTE, direction: 'right' })
    s.setEditPath(NOTE)
    b.handleDisplay({ action: 'close', path: NOTE })
    expect([tab(NOTE)?.path ?? null, tab(NOTE)?.source === 'claude']).toEqual([NOTE, true])
    expect(s.getApp().editPath).toBe(NOTE)
    expect(splits()).toEqual([])
    expect(s.closeAiTab(NOTE)).toBe('editing')
    s.setEditPath(null)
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
