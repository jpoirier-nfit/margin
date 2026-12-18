import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type FileOpsSettings } from './settings'
import { clipboardForTree, menuItems, pasteBlocked, treeKey, undoKey, type MenuContext, type MenuItem } from './treeMenu'

const flags = (patch: Partial<FileOpsSettings> = {}): FileOpsSettings => ({ ...DEFAULT_SETTINGS.fileOps, ...patch })
const ctx = (patch: Partial<MenuContext> = {}): MenuContext => ({
  flags: flags(), root: '/r', targets: [], clipboard: null, undo: null, redo: null, ...patch,
})
const items = (c: MenuContext) => menuItems(c).filter((m): m is MenuItem => m !== 'sep')
const ids = (c: MenuContext) => items(c).map((m) => m.id)
const find = (c: MenuContext, id: string) => items(c).find((m) => m.id === id)

const file = { path: '/r/a.md', isDir: false }
const dir = { path: '/r/docs', isDir: true }

describe('menuItems', () => {
  it('the background menu starts with Undo and Redo and their descriptions', () => {
    const c = ctx({ undo: 'Moved 3 items to "docs"', redo: null })
    expect(ids(c).slice(0, 2)).toEqual(['undo', 'redo'])
    expect(find(c, 'undo')).toEqual({ id: 'undo', label: 'Undo Moved 3 items to "docs"', disabled: null })
    expect(find(c, 'redo')?.disabled).toBe('Nothing to redo.')
  })

  it('a file row offers every operation and no folder-only items', () => {
    expect(ids(ctx({ targets: [file] }))).toEqual(['rename', 'duplicate', 'cut', 'copy', 'paste', 'trash', 'reveal', 'copyPath'])
  })

  it('a folder row adds new note and folder, Set as root and Open in new view', () => {
    expect(ids(ctx({ targets: [dir] }))).toEqual([
      'newNote', 'newFolder', 'rename', 'duplicate', 'cut', 'copy', 'paste', 'trash', 'reveal', 'copyPath', 'setRoot', 'newPane',
    ])
    expect(find(ctx({ targets: [dir] }), 'newPane')?.label).toBe('Open in new view')
  })

  it('New file appears only when any file type is allowed', () => {
    expect(ids(ctx({ targets: [dir] }))).not.toContain('newFile')
    expect(ids(ctx({ targets: [dir], flags: flags({ newFileAnyType: true }) }))).toContain('newFile')
  })

  it('with the master switch off only the read-only menu is left', () => {
    const off = flags({ master: false, newFileAnyType: true })
    expect(ids(ctx({ flags: off }))).toEqual(['newNote', 'newFolder', 'reveal', 'copyPath', 'newPane'])
    expect(ids(ctx({ flags: off, targets: [file] }))).toEqual(['reveal', 'copyPath'])
  })

  it('New folder is disabled when the master switch is on and New folder is off', () => {
    expect(find(ctx({ targets: [dir], flags: flags({ newFolder: false }) }), 'newFolder')?.disabled).toBe('New folder is off in Settings.')
    expect(find(ctx({ targets: [dir], flags: flags({ master: false, newFolder: false }) }), 'newFolder')?.disabled).toBeNull()
  })

  it('a switch that is off disables its items with the reason', () => {
    const c = ctx({ targets: [file], flags: flags({ rename: false, move: false, trash: false }) })
    expect(find(c, 'rename')?.disabled).toBe('Renaming is off in Settings.')
    expect(find(c, 'cut')?.disabled).toBe('Moving is off in Settings.')
    expect(find(c, 'trash')?.disabled).toBe('Move to Trash is off in Settings.')
    expect(find(c, 'copy')?.disabled).toBeNull()
  })

  it('multi-select: rename needs one item, duplicate needs one folder, paste needs one target', () => {
    const two = ctx({ targets: [file, dir], clipboard: { mode: 'copy', paths: ['/r/x.md'] } })
    expect(find(two, 'rename')?.disabled).toBe('Select one item to rename.')
    expect(find(two, 'duplicate')?.disabled).toBeNull()
    expect(find(two, 'paste')?.disabled).toBe('Select one folder to paste into.')
    expect(find(two, 'copyPath')?.label).toBe('Copy paths')
    expect(find(ctx({ targets: [file, { path: '/r/docs/b.md', isDir: false }] }), 'duplicate')?.disabled)
      .toBe('Select items in one folder to duplicate.')
  })

  it('paste shows the count, and is disabled with nothing to paste', () => {
    expect(find(ctx(), 'paste')?.disabled).toBe('Cut or copy something first.')
    const c = ctx({ targets: [dir], clipboard: { mode: 'cut', paths: ['/r/a.md', '/r/b.md'] } })
    expect(find(c, 'paste')).toEqual({ id: 'paste', label: 'Paste 2 items', disabled: null })
  })
})

describe('pasteBlocked', () => {
  it('refuses a cut folder pasted into itself and a cut pasted where it already is', () => {
    expect(pasteBlocked({ mode: 'cut', paths: ['/r/docs'] }, '/r/docs', '/r', flags())).toBe('"docs" cannot go inside itself.')
    expect(pasteBlocked({ mode: 'cut', paths: ['/r/a.md'] }, '/r', '/r', flags())).toBe('Already in this folder.')
    expect(pasteBlocked({ mode: 'copy', paths: ['/r/a.md'] }, '/r', '/r', flags())).toBeNull()
  })

  it('follows the switch for the clipboard mode', () => {
    expect(pasteBlocked({ mode: 'copy', paths: ['/r/a.md'] }, '/r/docs', '/r', flags({ copy: false }))).toBe('Copying is off in Settings.')
  })
})

const key = (k: string, mods: Partial<{ metaKey: boolean; shiftKey: boolean; altKey: boolean; ctrlKey: boolean }> = {}) => ({
  key: k, metaKey: false, shiftKey: false, altKey: false, ctrlKey: false, ...mods,
})

describe('shortcut routing', () => {
  it('Cmd-Z and Cmd-Shift-Z undo and redo outside text fields only', () => {
    expect(undoKey(key('z', { metaKey: true }), false)).toBe('undo')
    expect(undoKey(key('Z', { metaKey: true, shiftKey: true }), false)).toBe('redo')
    expect(undoKey(key('z', { metaKey: true }), true)).toBeNull()
    expect(undoKey(key('z', { metaKey: true, altKey: true }), false)).toBeNull()
    expect(undoKey(key('z'), false)).toBeNull()
  })

  it.each([
    [key('a', { metaKey: true }), 'selectAll'],
    [key('F2'), 'rename'],
    [key('Enter'), 'rename'],
    [key('Delete'), 'trash'],
    [key('Backspace', { metaKey: true }), 'trash'],
    [key('Escape'), 'clear'],
    [key('Backspace'), null],
    [key('Enter', { shiftKey: true }), null],
    [key('a'), null],
  ])('tree key %o routes to %s', (e, cmd) => {
    expect(treeKey(e, false)).toBe(cmd)
  })

  it('the tree ignores every key while a text field, such as the rename box, has focus', () => {
    for (const e of [key('a', { metaKey: true }), key('Enter'), key('Delete'), key('Backspace', { metaKey: true })]) {
      expect(treeKey(e, true)).toBeNull()
    }
  })

  it('cut, copy and paste belong to the tree only with tree focus and no text field', () => {
    expect(clipboardForTree(false, true)).toBe(true)
    expect(clipboardForTree(true, true)).toBe(false)
    expect(clipboardForTree(false, false)).toBe(false)
  })
})
