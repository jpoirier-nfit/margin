import { describe, expect, it } from 'vitest'
import {
  clickSelection, contextSelection, dropTarget, emptySelection, pasteTarget, remapPath, selectAll,
} from './treeSelection'

const R = '/r'
const rows = ['/r/a', '/r/a/x.md', '/r/b.md', '/r/c.md', '/r/d']
const plain = { meta: false, shift: false }

describe('clickSelection', () => {
  it('a plain click selects only that row and anchors there', () => {
    expect(clickSelection({ paths: ['/r/a', '/r/b.md'], anchor: '/r/a' }, '/r/c.md', plain, rows))
      .toEqual({ paths: ['/r/c.md'], anchor: '/r/c.md' })
  })

  it('Cmd-click toggles a row in and out', () => {
    const one = clickSelection(emptySelection, '/r/b.md', plain, rows)
    const two = clickSelection(one, '/r/d', { meta: true, shift: false }, rows)
    expect(two.paths).toEqual(['/r/b.md', '/r/d'])
    expect(clickSelection(two, '/r/b.md', { meta: true, shift: false }, rows).paths).toEqual(['/r/d'])
  })

  it('Shift-click selects the range from the anchor in tree order, either direction', () => {
    const start = clickSelection(emptySelection, '/r/c.md', plain, rows)
    expect(clickSelection(start, '/r/a/x.md', { meta: false, shift: true }, rows))
      .toEqual({ paths: ['/r/a/x.md', '/r/b.md', '/r/c.md'], anchor: '/r/c.md' })
    expect(clickSelection(start, '/r/d', { meta: false, shift: true }, rows).paths).toEqual(['/r/c.md', '/r/d'])
  })

  it('Shift-click with no anchor on screen selects just the row and anchors it', () => {
    expect(clickSelection({ paths: [], anchor: '/r/gone' }, '/r/b.md', { meta: false, shift: true }, rows))
      .toEqual({ paths: ['/r/b.md'], anchor: '/r/b.md' })
  })
})

describe('selectAll and contextSelection', () => {
  it('Cmd-A takes every visible row of the pane', () => {
    expect(selectAll(rows)).toEqual({ paths: rows, anchor: '/r/a' })
    expect(selectAll([])).toEqual({ paths: [], anchor: null })
  })

  it('a right-click keeps the selection it is part of and otherwise replaces it', () => {
    const sel = { paths: ['/r/b.md', '/r/c.md'], anchor: '/r/b.md' }
    expect(contextSelection(sel, '/r/c.md')).toBe(sel)
    expect(contextSelection(sel, '/r/d')).toEqual({ paths: ['/r/d'], anchor: '/r/d' })
  })
})

describe('dropTarget', () => {
  it.each([
    ['onto a folder drops into it', { path: '/r/d', isDir: true }, '/r/d'],
    ['onto a file drops into its parent', { path: '/r/a/x.md', isDir: false }, '/r/a'],
    ['onto the background drops into the root', null, '/r'],
  ])('%s', (_, over, dir) => {
    expect(dropTarget(['/r/zz/e.md'], over, R, false)).toEqual({ ok: true, dir })
  })

  it('refuses a folder dropped into itself or into a folder inside it', () => {
    expect(dropTarget(['/r/a'], { path: '/r/a', isDir: true }, R, false))
      .toEqual({ ok: false, dir: '/r/a', reason: '"a" cannot go inside itself.' })
    expect(dropTarget(['/r/b.md', '/r/a'], { path: '/r/a/x.md', isDir: false }, R, true).ok).toBe(false)
  })

  it('refuses items or a folder outside the pane root', () => {
    expect(dropTarget(['/other/z.md'], null, R, false))
      .toEqual({ ok: false, dir: '/r', reason: '"z.md" is outside this pane\'s folder.' })
    expect(dropTarget(['/r/b.md'], { path: '/elsewhere', isDir: true }, R, false).ok).toBe(false)
    expect(dropTarget(['/r'], null, R, false).ok).toBe(false)
  })

  it('a move into the folder the items are already in does nothing, a copy there duplicates', () => {
    expect(dropTarget(['/r/b.md', '/r/c.md'], null, R, false))
      .toEqual({ ok: false, dir: '/r', reason: 'Already in this folder.' })
    expect(dropTarget(['/r/b.md'], { path: '/r/c.md', isDir: false }, R, true)).toEqual({ ok: true, dir: '/r' })
  })

  it('a similarly named sibling is not "inside" the folder', () => {
    expect(dropTarget(['/r/a'], { path: '/r/ab', isDir: true }, R, false)).toEqual({ ok: true, dir: '/r/ab' })
  })
})

describe('pasteTarget and remapPath', () => {
  it('pastes into the selected folder, the parent of a selected file, or the root', () => {
    expect(pasteTarget({ path: '/r/d', isDir: true }, R)).toBe('/r/d')
    expect(pasteTarget({ path: '/r/a/x.md', isDir: false }, R)).toBe('/r/a')
    expect(pasteTarget(null, R)).toBe('/r')
  })

  it('follows a moved item and anything inside a moved folder', () => {
    const pairs: [string, string][] = [['/r/a', '/r/d/a'], ['/r/b.md', '/r/d/b.md']]
    expect(remapPath('/r/a/x.md', pairs)).toBe('/r/d/a/x.md')
    expect(remapPath('/r/b.md', pairs)).toBe('/r/d/b.md')
    expect(remapPath('/r/ab/y.md', pairs)).toBe('/r/ab/y.md')
  })
})
