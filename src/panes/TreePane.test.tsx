import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Entry } from '../lib/api'
import { defaultHidden, type HiddenSettings } from '../lib/hidden'

const created = vi.hoisted(() => ({ note: '', folder: '' }))
vi.mock('../lib/api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    registerRoot: async () => undefined,
    homeDir: async () => '/Users/alex',
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
    createNote: async () => created.note,
    createFolder: async () => created.folder,
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: async () => undefined }))
// These hooks have no server snapshot; the render reads their current state instead.
vi.mock('../lib/settingsStore', async (orig) => {
  const real = await orig<typeof import('../lib/settingsStore')>()
  return { ...real, useSettings: real.getSettings }
})
vi.mock('../lib/fileOpsStore', async (orig) => {
  const real = await orig<typeof import('../lib/fileOpsStore')>()
  return { ...real, useFileOps: real.getFileOps }
})
const hidden = vi.hoisted(() => ({ current: null as unknown as HiddenSettings, setHidden: vi.fn() }))
vi.mock('../lib/hiddenStore', () => ({ useHidden: () => hidden.current, setHidden: hidden.setHidden }))
const spy = vi.hoisted(() => ({ filterOf: null as unknown as ReturnType<typeof vi.fn> }))
vi.mock('../lib/treeFilter', async (orig) => {
  const real = await orig<typeof import('../lib/treeFilter')>()
  spy.filterOf = vi.fn(real.filterOf)
  return { ...real, filterOf: spy.filterOf }
})

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})
// The app store reads its root once, when it loads.
storage.set('margin.state.v1', JSON.stringify({ root: '/r', recents: ['/r'] }))

const { RootRows, TreePane, TreeRows, createNamed } = await import('./TreePane')
const { filterOf } = await import('../lib/treeFilter')
const ops = await import('../lib/fileOpsStore')
const store = await import('../lib/store')

type Ctx = Parameters<typeof TreeRows>[0]['ctx']
type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>

const e = (path: string, hidden = false, isDir = false): Entry => ({
  name: path.slice(path.lastIndexOf('/') + 1), path, is_dir: isDir, size: 0, mtime: 0, git: null, hidden,
})
const TOP = [e('/r/.DS_Store', true), e('/r/__pycache__', true, true), e('/r/a.md')]
const VIEW = { root: '/r', expanded: [], cursor: null }

function ctxWith(showHidden: boolean, fo: Partial<Parameters<typeof filterOf>[2]> = {}, app: Partial<Parameters<typeof filterOf>[3]> = {}): Ctx {
  const noop = () => {}
  return {
    pane: 'tree', root: '/r', flags: { master: true, move: true, copy: true, rename: true, trash: true, newFolder: true, newFileAnyType: false },
    sel: { paths: [], anchor: null },
    filter: filterOf(
      'tree', showHidden,
      { selections: {}, renaming: null, clipboard: null, made: [], ...fo },
      { selected: null, git: {}, dirtyDirs: new Set(), ...app },
      { cursor: null },
    ),
    cut: new Set(), dropDir: null,
    onRowClick: noop, onMenu: noop, onDragStart: noop, onDragOver: noop, onDrop: noop,
  } as unknown as Ctx
}

const paths = (html: string) => [...html.matchAll(/data-path="([^"]+)"/g)].map((m) => m[1])
const rows = (entries: Entry[], ctx: Ctx) =>
  paths(renderToStaticMarkup(<TreeRows entries={entries} depth={0} view={VIEW as never} ctx={ctx} />))

function elements(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement(node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}

beforeEach(() => {
  hidden.current = defaultHidden()
  hidden.setHidden.mockReset()
  spy.filterOf.mockClear()
})

describe('the tree rows', () => {
  it('with the switch off draw only the visible entries, and with it on every entry, the hidden ones dimmed', () => {
    expect(rows(TOP, ctxWith(false))).toEqual(['/r/a.md'])
    const html = renderToStaticMarkup(<TreeRows entries={TOP} depth={0} view={VIEW as never} ctx={ctxWith(true)} />)
    expect(paths(html)).toEqual(['/r/.DS_Store', '/r/__pycache__', '/r/a.md'])
    expect(html.match(/hidden-file/g)).toHaveLength(2)
  })

  it('keep hidden rows the owner selected (switch on, Cmd-A, switch off) on screen', () => {
    const all = { tree: { paths: TOP.map((x) => x.path), anchor: TOP[0].path } }
    expect(rows(TOP, ctxWith(false, { selections: all }))).toEqual(['/r/.DS_Store', '/r/__pycache__', '/r/a.md'])
  })

  it.each([
    ['the renaming row', { renaming: { pane: 'tree', path: '/r/.DS_Store' } }, {}],
    ['what was made this session', { made: ['/r/.DS_Store'] }, {}],
    ['the clipboard', { clipboard: { mode: 'cut' as const, paths: ['/r/.DS_Store'] } }, {}],
    ['the selected file', {}, { selected: '/r/.DS_Store' }],
    ['a tracked git change', {}, { git: { '/r/.DS_Store': 'modified' } }],
  ])('keep %s on screen', (_name, fo, app) => {
    expect(rows(TOP, ctxWith(false, fo, app))).toEqual(['/r/.DS_Store', '/r/a.md'])
  })
})

describe('the root rows', () => {
  it('say how many are hidden when every entry is left out, and the note turns hidden files on', () => {
    const only = TOP.slice(0, 2)
    const html = renderToStaticMarkup(<RootRows entries={only} view={VIEW as never} ctx={ctxWith(false)} />)
    expect(html).toContain('2 hidden. Show hidden files')
    hidden.current = { ...defaultHidden(), custom: '*.orig' }
    const button = elements(RootRows({ entries: only, view: VIEW as never, ctx: ctxWith(false) })).find((x) => x.type === 'button')!
    ;(button.props.onClick as () => void)()
    expect(hidden.setHidden).toHaveBeenCalledWith({ ...defaultHidden(), custom: '*.orig', showInTree: true })
  })

  it('have no note when something is drawn', () => {
    expect(renderToStaticMarkup(<RootRows entries={TOP} view={VIEW as never} ctx={ctxWith(false)} />)).not.toContain('hidden-note')
  })
})

describe('the files pane', () => {
  it.each([true, false])('builds its filter from the switch (%s), the file operations state, the app state and its view', (on) => {
    hidden.current = { ...defaultHidden(), showInTree: on }
    const panel = { id: 'tree', setTitle: () => {} }
    renderToStaticMarkup(<TreePane {...({ api: panel } as unknown as Parameters<typeof TreePane>[0])} />)
    const [pane, showHidden, fo, app, view] = spy.filterOf.mock.calls[0]
    expect([pane, showHidden]).toEqual(['tree', on])
    expect(fo).toBe(ops.getFileOps())
    expect(app).toBe(store.getApp())
    expect(view).toEqual(store.paneView(store.getApp(), 'tree'))
  })
})

describe('createNamed', () => {
  it.each([
    ['note', 'note' as const, '/r/.hidden-note.md'],
    ['folder', 'folder' as const, '/r/__pycache__'],
  ])('with file operations off a new %s is kept on screen for the session', async (_name, kind, path) => {
    created.note = created.folder = path
    expect(await createNamed('/r', '/r', kind, 'x', 'tree', false)).toBe(path)
    expect(ops.getFileOps().made).toContain(path)
  })
})
