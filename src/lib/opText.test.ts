import { describe, expect, it } from 'vitest'
import type { FileAction, ItemRecord, OpRecord } from './fileOps'
import { baseNameRange, nameError } from './names'
import { allSkipped, conflictTitle, describe as text, errorText } from './opText'

const done = (from: string | null, to: string | null): ItemRecord => ({ from, to, outcome: 'done', replaced: null })
const skipped = (from: string): ItemRecord => ({ from, to: null, outcome: 'skipped', replaced: null })
const rec = (kind: OpRecord['kind'], items: ItemRecord[]): OpRecord => ({ kind, items })

describe('toast text', () => {
  it.each<[string, FileAction, OpRecord, string]>([
    ['a move of several', { op: 'move', sources: ['/r/a', '/r/b', '/r/c'], destDir: '/r/docs', conflict: 'keep_both' },
      rec('move', [done('/r/a', '/r/docs/a'), done('/r/b', '/r/docs/b'), done('/r/c', '/r/docs/c')]), 'Moved 3 items to "docs"'],
    ['a move of one with a skip', { op: 'move', sources: ['/r/a.md', '/r/b'], destDir: '/r/docs', conflict: 'skip' },
      rec('move', [done('/r/a.md', '/r/docs/a.md'), skipped('/r/b')]), 'Moved "a.md" to "docs", skipped 1'],
    ['a copy', { op: 'copy', sources: ['/r/a.md'], destDir: '/r/docs', conflict: 'keep_both' },
      rec('copy', [done('/r/a.md', '/r/docs/a.md')]), 'Copied "a.md" to "docs"'],
    ['a copy into the same folder', { op: 'copy', sources: ['/r/a.md', '/r/b.md'], destDir: '/r', conflict: 'keep_both' },
      rec('copy', [done('/r/a.md', '/r/a 2.md'), done('/r/b.md', '/r/b 2.md')]), 'Duplicated 2 items'],
    ['a rename', { op: 'rename', path: '/r/a.md', newName: ' b.md ' }, rec('rename', [done('/r/a.md', '/r/b.md')]), 'Renamed "a.md" to "b.md"'],
    ['a trash', { op: 'trash', paths: ['/r/a', '/r/b'] }, rec('trash', [done('/r/a', '/T/a'), done('/r/b', '/T/b')]), 'Moved 2 items to the Trash'],
    ['a new folder', { op: 'createFolder', parent: '/r', name: 'x' }, rec('create_folder', [done(null, '/r/x')]), 'Created the folder "x"'],
    ['a new note', { op: 'createFile', parent: '/r', name: 'todo' }, rec('create_file', [done(null, '/r/todo.md')]), 'Created "todo.md"'],
  ])('%s', (_, action, record, expected) => {
    expect(text(action, record)).toBe(expected)
  })

  it('a batch reads like its first part, counting every item', () => {
    const action: FileAction = {
      op: 'batch',
      actions: [
        { op: 'move', sources: ['/r/a'], destDir: '/r/d', conflict: 'keep_both' },
        { op: 'move', sources: ['/r/b'], destDir: '/r/d', conflict: 'replace' },
      ],
    }
    expect(text(action, rec('move', [done('/r/a', '/r/d/a'), done('/r/b', '/r/d/b')]))).toBe('Moved 2 items to "d"')
  })

  it('skips and errors read calmly', () => {
    expect(allSkipped(1)).toBe('Skipped 1 item')
    expect(allSkipped(3)).toBe('Skipped 3 items')
    expect(errorText(new Error('"a" already exists.'))).toBe('"a" already exists.')
    expect(errorText('DESTINATION_EXISTS')).toBe('Something with that name already exists where it came from.')
  })
})

describe('names', () => {
  it.each([
    ['', 'Give it a name.'],
    ['   ', 'Give it a name.'],
    ['a/b', "Names can't contain / \\ or :"],
    ['a:b', "Names can't contain / \\ or :"],
    ['.env', "Names can't start with a dot."],
    ['two\nlines', "Names can't contain control characters such as a line break."],
    ['bell\u0007', "Names can't contain control characters such as a line break."],
    ['x'.repeat(201), 'That name is too long.'],
    ['é'.repeat(101), 'That name is too long.'],
    ['plan v2.md', null],
  ])('%j -> %s', (name, error) => {
    expect(nameError(name)).toBe(error)
  })

  it('rename selects the base name of a file and the whole name of a folder', () => {
    expect(baseNameRange('launch-plan.md', false)).toEqual([0, 11])
    expect(baseNameRange('archive.tar.gz', false)).toEqual([0, 11])
    expect(baseNameRange('Makefile', false)).toEqual([0, 8])
    expect(baseNameRange('v1.2', true)).toEqual([0, 4])
  })
})

describe('conflictTitle', () => {
  it.each([
    [false, false, '"a.md" already exists in "docs"'],
    [false, true, '"a.md" already exists in "docs"'],
    [true, false, '"a.md" already exists in "docs" (hidden in the tree)'],
    [true, true, '"a.md" already exists in "docs"'],
  ])('existing hidden %s, hidden files shown %s', (existingHidden, shown, title) => {
    expect(conflictTitle('/r/a.md', '/r/docs', existingHidden, shown)).toBe(title)
  })
})
