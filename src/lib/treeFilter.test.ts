import { describe, expect, it } from 'vitest'
import { allHiddenNote, filterOf, shownInTree, treeRows, type TreeFilter } from './treeFilter'
import { clickSelection, selectAll, emptySelection } from './treeSelection'

const NONE = { git: {}, dirtyDirs: new Set<string>() }
const off: TreeFilter = { showHidden: false, keep: [], ...NONE }
const on: TreeFilter = { showHidden: true, keep: [], ...NONE }
const keeping = (...keep: string[]): TreeFilter => ({ ...off, keep })
const e = (path: string, hidden = false, isDir = false) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), hidden, is_dir: isDir })

describe('shownInTree', () => {
  it.each([
    ['a visible file with the switch off', e('/r/a.md'), off, true],
    ['a hidden file with the switch off', e('/r/.DS_Store', true), off, false],
    ['a hidden file with the switch on', e('/r/.DS_Store', true), on, true],
    ['a visible file with the switch on', e('/r/a.md'), on, true],
    ['a hidden file that is kept', e('/r/.DS_Store', true), keeping('/r/.DS_Store'), true],
    ['a hidden folder holding a kept path', e('/r/__pycache__', true, true), keeping('/r/__pycache__/x.pyc'), true],
    ['a hidden file whose name only starts like a kept path', e('/r/.DS_Store', true), keeping('/r/.DS_Store2'), false],
    ['a hidden folder next to a kept sibling', e('/r/__pycache__', true, true), keeping('/r/__pycache__x/y'), false],
    ['a hidden file inside a kept folder', e('/r/kept/.DS_Store', true), keeping('/r/kept'), false],
    ['a hidden tracked file with a git change', e('/r/x.pyc', true), { ...off, git: { '/r/x.pyc': 'modified' } }, true],
    ['a hidden folder holding a git change', e('/r/__pycache__', true, true), { ...off, dirtyDirs: new Set(['/r/__pycache__']) }, true],
    ['a hidden file next to a git change', e('/r/y.pyc', true), { ...off, git: { '/r/x.pyc': 'modified' }, dirtyDirs: new Set(['/r']) }, false],
  ])('%s', (_name, entry, filter, shown) => {
    expect(shownInTree(entry, filter)).toBe(shown)
  })
})

/** Draws a tree the way TreePane's rows do: each folder listing through `treeRows`, open folders recursed. */
function drawn(listing: Record<string, ReturnType<typeof e>[]>, dir: string, open: string[], filter: TreeFilter): string[] {
  return treeRows(listing[dir] ?? [], filter).flatMap((x) => [x.path, ...(open.includes(x.path) ? drawn(listing, x.path, open, filter) : [])])
}

const LISTING = {
  '/r': [e('/r/.DS_Store', true), e('/r/__pycache__', true, true), e('/r/docs', false, true), e('/r/a.md'), e('/r/only-junk', false, true)],
  '/r/__pycache__': [e('/r/__pycache__/x.pyc', true), e('/r/__pycache__/readme.md')],
  '/r/docs': [e('/r/docs/b.md'), e('/r/docs/._b.md', true)],
  '/r/only-junk': [e('/r/only-junk/.DS_Store', true)],
}
const OPEN = ['/r/__pycache__', '/r/docs', '/r/only-junk']

describe('treeRows over a whole tree', () => {
  it('with the switch off a hidden folder takes its children, visible children of visible folders stay, and a folder of only hidden files is empty', () => {
    expect(drawn(LISTING, '/r', OPEN, off)).toEqual(['/r/docs', '/r/docs/b.md', '/r/a.md', '/r/only-junk'])
  })

  it('with the switch on every entry is drawn in listing order', () => {
    expect(drawn(LISTING, '/r', OPEN, on)).toEqual([
      '/r/.DS_Store', '/r/__pycache__', '/r/__pycache__/x.pyc', '/r/__pycache__/readme.md', '/r/docs', '/r/docs/b.md',
      '/r/docs/._b.md', '/r/a.md', '/r/only-junk', '/r/only-junk/.DS_Store',
    ])
  })

  it('a kept file inside a hidden folder brings the folder, and the folder shows its visible children only', () => {
    const f = keeping('/r/__pycache__/x.pyc')
    expect(drawn(LISTING, '/r', OPEN, f)).toEqual([
      '/r/__pycache__', '/r/__pycache__/x.pyc', '/r/__pycache__/readme.md', '/r/docs', '/r/docs/b.md', '/r/a.md', '/r/only-junk',
    ])
  })

  it('Cmd-A selects only drawn rows, so no hidden file is selected for Trash', () => {
    const rows = drawn(LISTING, '/r', OPEN, off)
    const all = selectAll(rows)
    expect(all.paths).toEqual(rows)
    expect(all.paths.some((p) => p.includes('.DS_Store') || p.includes('__pycache__') || p.includes('._b.md'))).toBe(false)
  })

  it('a Shift range over drawn rows skips the hidden rows between its ends', () => {
    const rows = drawn(LISTING, '/r', OPEN, off)
    const from = clickSelection(emptySelection, '/r/docs/b.md', { meta: false, shift: false }, rows)
    expect(clickSelection(from, '/r/only-junk', { meta: false, shift: true }, rows).paths).toEqual(['/r/docs/b.md', '/r/a.md', '/r/only-junk'])
  })
})

describe('filterOf', () => {
  const fo = {
    selections: { tree: { paths: ['/r/s1', '/r/s2'], anchor: '/r/s1' }, other: { paths: ['/r/o'], anchor: '/r/o' } },
    renaming: { pane: 'tree', path: '/r/ren' },
    clipboard: { mode: 'cut' as const, paths: ['/r/clip'] },
    made: ['/r/new'],
  }
  const app = { selected: '/r/sel', git: { '/r/g': 'modified' }, dirtyDirs: new Set(['/r']) }

  it('carries the switch and the git state, and keeps the selection, selected file, cursor, renaming row, clipboard and what was made', () => {
    expect(filterOf('tree', false, fo, app, { cursor: '/r/cur' })).toEqual({
      showHidden: false, keep: ['/r/s1', '/r/s2', '/r/sel', '/r/cur', '/r/ren', '/r/clip', '/r/new'], git: app.git, dirtyDirs: app.dirtyDirs,
    })
    expect(filterOf('tree', true, fo, app, { cursor: null }).showHidden).toBe(true)
  })

  it("keeps another pane's selection and renaming row out", () => {
    const keep = filterOf('other', false, fo, app, { cursor: null }).keep
    expect(keep).toContain('/r/o')
    expect(keep).not.toContain('/r/s1')
    expect(keep).not.toContain('/r/ren')
  })

  it('leaves out the parts that are not set', () => {
    const empty = { selections: {}, renaming: null, clipboard: null, made: [] }
    expect(filterOf('tree', false, empty, { ...app, selected: null }, { cursor: null }).keep).toEqual([])
  })

  it('a just-made hidden file stays on screen after the selection moves elsewhere', () => {
    const f = filterOf('tree', false, { ...fo, made: ['/r/.DS_Store'] }, { ...app, selected: '/r/a.md' }, { cursor: null })
    expect(treeRows(LISTING['/r'], f).map((x) => x.path)).toEqual(['/r/.DS_Store', '/r/docs', '/r/a.md', '/r/only-junk'])
  })

  it('a hidden file on the cut clipboard stays on screen', () => {
    const f = filterOf('tree', false, { ...fo, made: [], clipboard: { mode: 'cut', paths: ['/r/.DS_Store'] } }, app, { cursor: null })
    expect(shownInTree(e('/r/.DS_Store', true), f)).toBe(true)
  })
})

describe('allHiddenNote', () => {
  it.each([
    ['no entries', [], off, null],
    ['some drawn', [e('/r/a.md'), e('/r/.DS_Store', true)], off, null],
    ['every one left out', [e('/r/.DS_Store', true), e('/r/x.pyc', true)], off, '2 hidden. Show hidden files'],
    ['every one hidden but the switch on', [e('/r/.DS_Store', true)], on, null],
  ])('%s', (_name, entries, filter, note) => {
    expect(allHiddenNote(entries, filter)).toBe(note)
  })
})
