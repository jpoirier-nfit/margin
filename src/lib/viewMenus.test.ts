import { beforeEach, describe, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => ({ files: new Set<string>(), dialog: null as string | null, picked: [] as unknown[] }))

vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p.replace(/\/+$/, ''),
    homeDir: async () => '/Users/demo',
    listDir: async (p: string) => {
      if (fs.files.has(p)) throw new Error(`${p}: not a directory`)
      return []
    },
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: async (o: unknown) => (fs.picked.push(o), fs.dialog),
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

type Store = typeof import('./store')
type Dock = typeof import('./dock')
type Views = typeof import('./viewMenus')
let s: Store
let d: Dock
let v: Views

/** A dock that records panels and their groups the way dockview does for what these paths use: a pane added
 *  `within` a group or beside a panel joins that group, any other opens a group of its own. */
function fakeDock() {
  type Group = { id: string; panels: Panel[]; activePanel?: Panel }
  type Panel = { id: string; active: boolean; group: Group; api: { setSize: () => void; setActive: () => void } }
  const panels: Panel[] = []
  const groups: Group[] = []
  const add = (id: string, group?: Group) => {
    const g = group ?? { id: `g${groups.length + 1}`, panels: [] }
    if (!group) groups.push(g)
    const p: Panel = { id, active: false, group: g, api: { setSize: () => undefined, setActive: () => panels.forEach((x) => (x.active = x === p)) } }
    g.panels.push(p)
    g.activePanel = p
    panels.push(p)
  }
  add('tree')
  add('viewer')
  const positions: unknown[] = []
  const groupOf = (pos?: { referenceGroup?: Group; referencePanel?: string; direction?: string }) =>
    pos?.direction !== 'within' ? undefined : pos.referenceGroup ?? panels.find((p) => p.id === pos.referencePanel)?.group
  return {
    panels,
    groups,
    positions,
    addPanel: (o: { id: string; position?: Parameters<typeof groupOf>[0] }) => (positions.push(o.position), add(o.id, groupOf(o.position))),
    getPanel: (id: string) => panels.find((p) => p.id === id),
  }
}
let dock: ReturnType<typeof fakeDock>
const treeIds = () => dock.panels.map((p) => p.id).filter((id) => id.startsWith('tree'))
const flush = () => new Promise((r) => setTimeout(r, 0))
const keyEvent = (key: string, mods: Partial<Record<'metaKey' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'repeat', boolean>> = { metaKey: true }) => {
  const e = { key, metaKey: false, shiftKey: false, altKey: false, ctrlKey: false, repeat: false, ...mods, prevented: false, preventDefault: () => (e.prevented = true) }
  return e
}

beforeEach(async () => {
  fs.files.clear()
  fs.dialog = null
  fs.picked = []
  vi.resetModules()
  s = await import('./store')
  d = await import('./dock')
  v = await import('./viewMenus')
  dock = fakeDock()
  d.setDock(dock as never)
  await s.setRoot('/Users/demo/dev')
})

const free = { inText: false, modalOpen: false }
const typing = { inText: true, modalOpen: false }

describe('viewKey', () => {
  it.each([
    ['Cmd-T', keyEvent('t'), free, 'newView'],
    ['Cmd-T with caps lock', keyEvent('T'), free, 'newView'],
    ['Cmd-O', keyEvent('o'), free, 'openFolder'],
    ['Cmd-T in a text field', keyEvent('t'), typing, null],
    ['Cmd-O in a text field', keyEvent('o'), typing, null],
    ['T without Cmd', keyEvent('t', {}), free, null],
    ['Cmd-Shift-T', keyEvent('t', { metaKey: true, shiftKey: true }), free, null],
    ['Cmd-Option-T', keyEvent('t', { metaKey: true, altKey: true }), free, null],
    ['Cmd-Ctrl-T', keyEvent('t', { metaKey: true, ctrlKey: true }), free, null],
    ['a held-down Cmd-T repeating', keyEvent('t', { metaKey: true, repeat: true }), free, null],
    ['Cmd-K, which is search', keyEvent('k'), free, null],
    ['Cmd-W, which closes a tab', keyEvent('w'), free, null],
    ['Cmd-T while an input method is composing', { ...keyEvent('t'), isComposing: true }, free, null],
    ['Cmd-T while a dialog is open', keyEvent('t'), { inText: false, modalOpen: true }, null],
    ['Cmd-O while a dialog is open', keyEvent('o'), { inText: false, modalOpen: true }, null],
  ])('%s', (_what, e, ctx, want) => expect(v.viewKey(e, ctx)).toBe(want))
})

describe('Cmd-T on the real store', () => {
  it('opens a new view at the active root and makes it active', () => {
    const e = keyEvent('t')
    expect(v.handleViewKey(e, free)).toBe(true)
    expect(e.prevented).toBe(true)
    expect(treeIds()).toEqual(['tree', 'tree:2'])
    expect(s.getApp().activePane).toBe('tree:2')
    expect(s.getApp().root).toBe('/Users/demo/dev')
    expect(s.paneView(s.getApp(), 'tree').root).toBe('/Users/demo/dev')
  })

  it('does nothing and leaves the key to the field while a text field has focus', () => {
    const e = keyEvent('t')
    expect(v.handleViewKey(e, typing)).toBe(false)
    expect(e.prevented).toBe(false)
    expect(treeIds()).toEqual(['tree'])
    expect(s.getApp().activePane).toBe('tree')
  })

  it('Cmd-O opens the folder picker at the active root and opens the choice as a view', async () => {
    fs.dialog = '/Users/demo/notes'
    expect(v.handleViewKey(keyEvent('o'), free)).toBe(true)
    await flush()
    expect(fs.picked).toEqual([{ directory: true, defaultPath: '/Users/demo/dev' }])
    expect(s.getApp().root).toBe('/Users/demo/notes')
    expect(s.paneView(s.getApp(), 'tree').root).toBe('/Users/demo/dev')
  })

  it('a second Cmd-O while the picker is open is swallowed, not a second picker', async () => {
    fs.dialog = '/Users/demo/notes'
    expect(v.handleViewKey(keyEvent('o'), free)).toBe(true)
    expect(v.isPicking()).toBe(true)
    const again = keyEvent('o')
    expect(v.handleViewKey(again, free)).toBe(true)
    expect(again.prevented).toBe(true)
    await flush()
    expect(fs.picked).toHaveLength(1)
    expect(treeIds()).toHaveLength(2)
    expect(v.isPicking()).toBe(false)
  })

  it('Browse... is refused too while a picker is open', async () => {
    v.handleViewKey(keyEvent('o'), free)
    await v.browseRoot()
    await flush()
    expect(fs.picked).toHaveLength(1)
  })

  it('a cancelled picker opens nothing', async () => {
    v.handleViewKey(keyEvent('o'), free)
    await flush()
    expect(treeIds()).toEqual(['tree'])
  })
})

describe('the "+" menu', () => {
  const items = (here: string | null = s.getApp().root) => v.plusMenu(s.getApp(), d.openViews().map((x) => x.root), here)
  const byId = (id: string, list = items()) => list.find((e) => e.kind === 'item' && e.id === id) as import('./menuNav').MenuItem

  const shape = (list: import('./menuNav').MenuEntry[]) =>
    list.map((e) => (e.kind === 'item' ? `${e.label}${e.hint ? ` [${e.hint}]` : ''}` : e.kind === 'note' ? e.text : e.kind))

  it('lists New view here, Open folder... and Recent roots with their keys, and the drag hint when folders drag', () => {
    expect(shape(items())).toEqual(['New view here [Cmd-T]', 'Open folder... [Cmd-O]', 'Recent roots'])
    expect(shape(v.plusMenu(s.getApp(), [], null, undefined, true))).toEqual([
      'New view here [Cmd-T]', 'Open folder... [Cmd-O]', 'Recent roots', 'sep', 'Or drag a folder onto the tab strip',
    ])
  })

  it('New view here opens a view at the root of the view the menu belongs to', () => {
    byId('newView', items('/Users/demo/other')).onSelect!({ alt: false })
    expect(s.getApp().activePane).toBe('tree:2')
    expect(s.getApp().root).toBe('/Users/demo/other')
  })

  it('Open folder... goes through the picker and opens a view', async () => {
    fs.dialog = '/Volumes/Work'
    byId('openFolder').onSelect!({ alt: false })
    await flush()
    expect(s.getApp().root).toBe('/Volumes/Work')
    expect(treeIds()).toHaveLength(2)
  })

  it('Recent roots shows each root in ~ form and tags the ones a view shows as open', async () => {
    await s.setRoot('/Users/demo/notes')
    await s.loadHome()
    const sub = byId('recent').sub!.filter((e) => e.kind === 'item') as import('./menuNav').MenuItem[]
    expect(sub.map((e) => [e.label, e.tag ?? '', e.current])).toEqual([
      ['~/notes', 'open', true],
      ['~/dev', '', false],
    ])
  })

  it('choosing a recent root that a view shows switches to that view; Option opens another', async () => {
    d.newViewHere('/Users/demo/a')
    expect(s.getApp().activePane).toBe('tree:2')
    const pick = (alt: boolean) => (byId('recent').sub!.find((e) => e.kind === 'item' && e.id === 'recent:/Users/demo/dev') as import('./menuNav').MenuItem).onSelect!({ alt })
    pick(false)
    expect(s.getApp().activePane).toBe('tree')
    expect(dock.getPanel('tree')!.active).toBe(true)
    expect(treeIds()).toHaveLength(2)
    pick(true)
    await flush()
    expect(treeIds()).toHaveLength(3)
    expect(s.getApp().root).toBe('/Users/demo/dev')
  })

  it('choosing a recent root that no view shows opens a view of it', async () => {
    await s.setRoot('/Users/demo/b')
    const r = byId('recent').sub!.find((e) => e.kind === 'item' && e.id === 'recent:/Users/demo/dev') as import('./menuNav').MenuItem
    r.onSelect!({ alt: false })
    await flush()
    expect(treeIds()).toHaveLength(2)
    expect(s.getApp().root).toBe('/Users/demo/dev')
  })

  it('says so when there are no recent roots', () => {
    expect(v.recentRootEntries({ recents: [], root: null, home: null }, [], () => undefined)).toEqual([{ kind: 'note', text: 'No recent roots yet.' }])
  })
})

describe('opening a folder as a view', () => {
  it('refuses a path that is not a folder: no view, and the reason shows', async () => {
    fs.files.add('/Users/demo/dev/readme.md')
    await d.openFolderAsView('/Users/demo/dev/readme.md')
    expect(treeIds()).toEqual(['tree'])
    expect(s.getApp().error).toContain('not a directory')
  })

  it('opens the canonical path', async () => {
    await d.openFolderAsView('/Users/demo/x/')
    expect(s.getApp().root).toBe('/Users/demo/x')
  })
})

describe('dropping a tree folder on the tab strip', () => {
  it.each([
    ['one folder', ['/r/a'], { path: '/r/a', is_dir: true }, '/r/a'],
    ['one file', ['/r/f.md'], { path: '/r/f.md', is_dir: false }, null],
    ['several items', ['/r/a', '/r/b'], { path: '/r/a', is_dir: true }, null],
    ['a selection the grabbed row is not the one of', ['/r/b'], { path: '/r/a', is_dir: true }, null],
  ])('%s', (_what, paths, entry, want) => {
    v.startFolderDrag(paths, entry)
    expect(v.draggedFolder()).toBe(want)
    v.endFolderDrag()
    expect(v.draggedFolder()).toBeNull()
  })

  it.each([
    ['a tab of a files group', 'tab', ['tree', 'viewer'], '/r/a', true],
    ['the empty strip of a files group', 'header_space', ['tree:2'], '/r/a', true],
    ['pane content', 'content', ['tree'], '/r/a', false],
    ['a layout edge', 'edge', ['tree'], '/r/a', false],
    ['a group without a files view', 'tab', ['viewer', 'recent'], '/r/a', false],
    ['no folder being dragged', 'tab', ['tree'], null, false],
  ])('accepts a drop on %s: %s', (_what, target, panels, folder, want) => {
    expect(v.acceptsFolderDrop(target, panels, folder)).toBe(want)
  })

  /** The two dockview events, fired by hand. */
  function fakeDnd() {
    let over: (e: unknown) => void = () => undefined
    let drop: (e: unknown) => void = () => undefined
    const api = {
      onUnhandledDragOver: (f: (e: unknown) => void) => ((over = f), { dispose: () => undefined }),
      onDidDrop: (f: (e: unknown) => void) => ((drop = f), { dispose: () => undefined }),
    }
    const page = new Map<string, () => void>()
    v.bindFolderDrop(api as never, {
      addEventListener: (t: string, f: () => void, capture?: boolean) => capture && page.set(t, f),
      removeEventListener: () => undefined,
    } as never)
    const group = (ids: string[]) => ({ id: `g:${ids.join(',')}`, panels: ids.map((id) => ({ id })) })
    return {
      page,
      over: (target: string, ids: string[]) => {
        let accepted = false
        over({ target, group: group(ids), accept: () => (accepted = true) })
        return accepted
      },
      drop: (ids: string[], index: number | undefined) => drop({ group: group(ids), index }),
      dropOn: (g: unknown, index: number) => drop({ group: g, index }),
    }
  }

  it('opens the dragged folder as a view when dropped on a files strip', async () => {
    const dnd = fakeDnd()
    v.startFolderDrag(['/Users/demo/dev/src'], { path: '/Users/demo/dev/src', is_dir: true })
    expect(dnd.over('tab', ['tree'])).toBe(true)
    expect(dnd.over('content', ['tree'])).toBe(false)
    const strip = dock.getPanel('tree')!.group
    dnd.dropOn(strip, 1)
    await flush()
    expect(treeIds()).toEqual(['tree', 'tree:2'])
    expect(s.getApp().root).toBe('/Users/demo/dev/src')
    expect(v.draggedFolder()).toBeNull()
    expect(dock.positions[dock.positions.length - 1]).toEqual({ referenceGroup: strip, direction: 'within', index: 1 })
  })

  it('forgets the drag when it ends anywhere, and after any drop has been handled', async () => {
    const dnd = fakeDnd()
    v.startFolderDrag(['/r/a'], { path: '/r/a', is_dir: true })
    dnd.page.get('dragend')!()
    expect(v.draggedFolder()).toBeNull()
    v.startFolderDrag(['/r/a'], { path: '/r/a', is_dir: true })
    dnd.page.get('drop')!()
    expect(v.draggedFolder()).toBe('/r/a')
    await flush()
    expect(v.draggedFolder()).toBeNull()
  })

  it('opens nothing for a dragged file, a drop on content or a drop on another group', async () => {
    const dnd = fakeDnd()
    v.startFolderDrag(['/Users/demo/dev/a.md'], { path: '/Users/demo/dev/a.md', is_dir: false })
    expect(dnd.over('tab', ['tree'])).toBe(false)
    dnd.drop(['tree'], 0)
    v.startFolderDrag(['/Users/demo/dev/src'], { path: '/Users/demo/dev/src', is_dir: true })
    dnd.drop(['tree'], undefined)
    v.startFolderDrag(['/Users/demo/dev/src'], { path: '/Users/demo/dev/src', is_dir: true })
    dnd.drop(['viewer'], 0)
    await flush()
    expect(treeIds()).toEqual(['tree'])
  })
})

describe('the toolbar options menu', () => {
  const shown: string[] = []
  let h: typeof import('./hiddenStore')
  const menu = () => v.optionsMenu(s.getApp(), d.openViews().map((x) => x.root), () => shown.push('hidden'), h.getHidden().showInTree)
  const byId = (id: string) => menu().find((e) => e.kind === 'item' && e.id === id) as import('./menuNav').MenuItem
  const run = (id: string) => byId(id).onSelect!({ alt: false })

  beforeEach(async () => {
    shown.length = 0
    h = await import('./hiddenStore')
  })

  it('holds Browse..., Recent roots, the filters and the footer, in that order', () => {
    expect(menu().map((e) => (e.kind === 'item' ? e.label : e.kind === 'sep' ? '-' : e.text))).toEqual([
      'Browse...', 'Recent roots', '-', 'Filters', 'Respect .gitignore', 'Hide system files...', 'Show hidden files in the tree', '-',
      'Filters apply to all views',
    ])
  })

  it('Show hidden files in the tree is off by default, flips the global setting, keeps the others and keeps the menu open', () => {
    h.setHidden({ ...h.getHidden(), custom: '*.orig' })
    expect(byId('hiddenInTree')).toMatchObject({ checked: false, keepOpen: true })
    expect(byId('hiddenInTree').title).toContain('left out of the tree; a folder holding only hidden files looks empty')
    run('hiddenInTree')
    expect(h.getHidden()).toMatchObject({ showInTree: true, custom: '*.orig' })
    expect(byId('hiddenInTree')).toMatchObject({ checked: true, title: 'Hidden files show in the tree, dimmed' })
    run('hiddenInTree')
    expect(h.getHidden().showInTree).toBe(false)
  })

  it('Respect .gitignore shows the setting, flips it in the store and keeps the menu open', () => {
    expect(byId('gitignore')).toMatchObject({ checked: true, keepOpen: true })
    run('gitignore')
    expect(s.getApp().respectIgnore).toBe(false)
    expect(byId('gitignore').checked).toBe(false)
    run('gitignore')
    expect(s.getApp().respectIgnore).toBe(true)
  })

  it('Hide system files... opens the hidden-files list', () => {
    run('hidden')
    expect(shown).toEqual(['hidden'])
  })

  it('Browse... re-roots the active view through the picker, without opening a view', async () => {
    fs.dialog = '/Users/demo/notes'
    run('browse')
    await flush()
    expect(fs.picked).toEqual([{ directory: true, defaultPath: '/Users/demo/dev' }])
    expect(s.getApp().root).toBe('/Users/demo/notes')
    expect(treeIds()).toEqual(['tree'])
  })

  it('a recent root re-roots the active view; its x forgets it', async () => {
    await s.setRoot('/Users/demo/notes')
    const sub = () => byId('recent').sub!.filter((e) => e.kind === 'item') as import('./menuNav').MenuItem[]
    const dev = sub().find((e) => e.id === 'recent:/Users/demo/dev')!
    dev.onSelect!({ alt: false })
    await flush()
    expect(s.getApp().root).toBe('/Users/demo/dev')
    expect(treeIds()).toEqual(['tree'])
    sub().find((e) => e.id === 'recent:/Users/demo/notes')!.onRemove!()
    expect(s.getApp().recents).toEqual(['/Users/demo/dev'])
  })
})

describe('filters are global', () => {
  it('one switch serves every view: set in one view, it holds in a new view and back in the first', async () => {
    s.setRespectIgnore(false)
    d.newViewHere('/Users/demo/other')
    expect(s.getApp().activePane).toBe('tree:2')
    expect(s.getApp().respectIgnore).toBe(false)
    d.focusView('tree')
    expect(s.getApp().respectIgnore).toBe(false)
    s.setRespectIgnore(true)
    d.focusView('tree:2')
    expect(s.getApp().activePane).toBe('tree:2')
    expect(s.getApp().respectIgnore).toBe(true)
    s.setRespectIgnore(false)
    d.focusView('tree')
    expect(s.getApp().respectIgnore).toBe(false)
    expect(Object.keys(s.paneView(s.getApp(), 'tree:2'))).not.toContain('respectIgnore')
  })
})

describe('the active view follows the shown tab', () => {
  /** Fires dockview's active panel change by hand. */
  function fakeTabs() {
    let fire: (e: { panel?: { id: string } }) => void = () => undefined
    d.followActiveTab({ onDidActivePanelChange: (f: typeof fire) => ((fire = f), { dispose: () => undefined }) } as never)
    return (id: string | undefined) => fire({ panel: id === undefined ? undefined : { id } })
  }

  it('clicking a files tab makes its view the one Cmd-T, the root box and Browse act on', async () => {
    const show = fakeTabs()
    d.newViewHere('/Users/demo/b')
    show('tree')
    expect(s.getApp().activePane).toBe('tree')
    expect(s.getApp().root).toBe('/Users/demo/dev')
    show('tree:2')
    expect(s.getApp().root).toBe('/Users/demo/b')
    v.handleViewKey(keyEvent('t'), free)
    expect(s.getApp().activePane).toBe('tree:3')
    expect(s.getApp().root).toBe('/Users/demo/b')
    fs.dialog = '/Users/demo/c'
    show('tree')
    await v.browseRoot()
    expect(s.paneView(s.getApp(), 'tree').root).toBe('/Users/demo/c')
    expect(s.paneView(s.getApp(), 'tree:2').root).toBe('/Users/demo/b')
  })

  it('ignores other panes and an empty change', () => {
    const show = fakeTabs()
    d.newViewHere('/Users/demo/b')
    show('viewer')
    show(undefined)
    expect(s.getApp().activePane).toBe('tree:2')
  })
})

describe('the "+" menu opens views in its own strip', () => {
  const strip = () => dock.getPanel('tree')!.group
  const entry = (id: string) => v.plusMenu(s.getApp(), [], '/Users/demo/x', { group: strip() as never }).find((e) => e.kind === 'item' && e.id === id) as import('./menuNav').MenuItem
  const last = () => dock.positions[dock.positions.length - 1]

  it('New view here lands as a tab of the group the "+" belongs to', () => {
    entry('newView').onSelect!({ alt: false })
    expect(last()).toEqual({ referenceGroup: strip(), direction: 'within' })
    expect(s.getApp().root).toBe('/Users/demo/x')
  })

  it('Open folder... and a recent root land there too', async () => {
    fs.dialog = '/Users/demo/y'
    entry('openFolder').onSelect!({ alt: false })
    await flush()
    expect(last()).toEqual({ referenceGroup: strip(), direction: 'within' })
    ;(entry('recent').sub!.find((e) => e.kind === 'item') as import('./menuNav').MenuItem).onSelect!({ alt: true })
    await flush()
    expect(dock.positions).toHaveLength(2)
    expect(last()).toEqual({ referenceGroup: strip(), direction: 'within' })
  })

  it('a group that has closed since the menu was built gives the home position instead', () => {
    d.newViewHere('/Users/demo/x', { group: { id: 'gone', panels: [] } as never })
    expect(last()).toEqual({ referencePanel: 'tree', direction: 'within' })
  })

  it('Cmd-T and Cmd-O open in the strip of the active view; View > New Files view keeps the home position', async () => {
    d.newViewHere('/Users/demo/b', { group: dock.getPanel('viewer')!.group as never })
    const other = dock.getPanel('tree:2')!.group
    expect(other).not.toBe(strip())
    v.handleViewKey(keyEvent('t'), free)
    expect(last()).toEqual({ referenceGroup: other, direction: 'within' })
    fs.dialog = '/Users/demo/c'
    v.handleViewKey(keyEvent('o'), free)
    await flush()
    expect(last()).toEqual({ referenceGroup: other, direction: 'within' })
    d.addFilesPane('/Users/demo/d')
    expect(last()).toEqual({ referencePanel: 'tree', direction: 'within' })
  })
})

describe('the "+" menu of a strip', () => {
  const on = { master: true, move: true, copy: true }
  const notes = (list: import('./menuNav').MenuEntry[] | null) => list!.filter((e) => e.kind === 'note').map((e) => (e as { text: string }).text)

  it('is built for the view the strip shows and opens views in that strip', () => {
    d.newViewHere('/Users/demo/b', { group: dock.getPanel('viewer')!.group as never })
    const g = dock.getPanel('tree:2')!.group
    const list = v.stripMenu(s.getApp(), g as never, on)!
    const item = list.find((e) => e.kind === 'item' && e.id === 'newView') as import('./menuNav').MenuItem
    expect(item.title).toBe('A new view of /Users/demo/b')
    item.onSelect!({ alt: false })
    expect(dock.positions[dock.positions.length - 1]).toEqual({ referenceGroup: g, direction: 'within' })
  })

  it('is absent while the strip shows another pane', () => {
    expect(v.stripMenu(s.getApp(), dock.getPanel('viewer')!.group as never, on)).toBeNull()
    expect(v.stripMenu(s.getApp(), { panels: [] } as never, on)).toBeNull()
  })

  it.each([
    ['file operations on', on, ['Or drag a folder onto the tab strip']],
    ['only copying allowed', { master: true, move: false, copy: true }, ['Or drag a folder onto the tab strip']],
    ['only moving allowed', { master: true, move: true, copy: false }, ['Or drag a folder onto the tab strip']],
    ['file operations off', { master: false, move: true, copy: true }, []],
    ['moving and copying off', { master: true, move: false, copy: false }, []],
  ])('shows the drag hint only when the tree drags folders: %s', (_what, ops, want) => {
    expect(notes(v.stripMenu(s.getApp(), dock.getPanel('tree')!.group as never, ops))).toEqual(want)
  })
})

describe('keyContextOf', () => {
  class FakeElement {
    constructor(readonly tagName: string, readonly isContentEditable = false) {}
  }
  beforeEach(() => vi.stubGlobal('HTMLElement', FakeElement))
  const page = (open: boolean) => ({ querySelector: (sel: string) => (open && sel === v.MODAL_SELECTOR ? {} : null) })

  it.each([
    ['a key from the body with nothing focused', new FakeElement('BODY'), null, false],
    ['a key from an input', new FakeElement('INPUT'), null, true],
    ['a key from the body while the note editor has focus', new FakeElement('BODY'), new FakeElement('TEXTAREA'), true],
    ['a key while a content-editable has focus', null, new FakeElement('DIV', true), true],
    ['a key from a button', new FakeElement('BUTTON'), new FakeElement('BUTTON'), false],
  ])('%s', (_what, target, focused, inText) => {
    expect(v.keyContextOf(target as never, focused as never, page(false))).toEqual({ inText, modalOpen: false })
  })

  it('sees an open dialog', () => {
    expect(v.keyContextOf(null, null, page(true)).modalOpen).toBe(true)
  })
})
