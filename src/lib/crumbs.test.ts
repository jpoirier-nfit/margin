import { describe, expect, it, vi } from 'vitest'
import {
  canClimbTo, canonicalRoot, crumbItems, focusStep, goUpOnKey, isGoUpKey, parentDir, pathCrumbs, showsUpRow, upRowGoes, upTarget, type CrumbItem,
} from './crumbs'

const HOME = '/Users/alex'
const labels = (items: CrumbItem[]) => items.map((i) => (i.kind === 'more' ? '...' : i.label))

describe('pathCrumbs', () => {
  it.each([
    ['the home folder itself', HOME, HOME, [['~', HOME]]],
    ['a folder under home', '/Users/alex/dev/margin', HOME, [['~', HOME], ['dev', '/Users/alex/dev'], ['margin', '/Users/alex/dev/margin']]],
    ['a folder outside home', '/opt/tools', HOME, [['/', '/'], ['opt', '/opt'], ['tools', '/opt/tools']]],
    ['the disk root', '/', HOME, [['/', '/']]],
    ['a root with a trailing slash', '/Users/alex/dev/', HOME, [['~', HOME], ['dev', '/Users/alex/dev']]],
    ['a home with a trailing slash', '/Users/alex/dev', '/Users/alex/', [['~', HOME], ['dev', '/Users/alex/dev']]],
    ['unicode names', '/Users/alex/Données/日本語 notes', HOME, [['~', HOME], ['Données', '/Users/alex/Données'], ['日本語 notes', '/Users/alex/Données/日本語 notes']]],
    ['a sibling whose name starts with the home name', '/Users/alex2/dev', HOME, [['/', '/'], ['Users', '/Users'], ['alex2', '/Users/alex2'], ['dev', '/Users/alex2/dev']]],
    ['the folder above home', '/Users', HOME, [['/', '/'], ['Users', '/Users']]],
    ['a volume', '/Volumes/Backup/photos', HOME, [['/', '/'], ['Volumes', '/Volumes'], ['Backup', '/Volumes/Backup'], ['photos', '/Volumes/Backup/photos']]],
    ['no home known', '/Users/alex/dev', null, [['/', '/'], ['Users', '/Users'], ['alex', HOME], ['dev', '/Users/alex/dev']]],
    ['a home of / is not shown as ~', '/opt', '/', [['/', '/'], ['opt', '/opt']]],
  ])('%s', (_name, root, home, want) => {
    expect(pathCrumbs(root, home).map((c) => [c.label, c.path])).toEqual(want)
  })

  it.each([
    ['a relative path', 'dev/margin'],
    ['a parent component', '/Users/alex/../bob'],
    ['a dot component', '/Users/./alex'],
    ['a doubled slash', '/Users//alex'],
    ['an empty string', ''],
  ])('gives no crumbs for %s, so nothing escapes the canonical root', (_name, root) => {
    expect(pathCrumbs(root, HOME)).toEqual([])
  })

  it('every crumb path is a prefix of the root at a folder boundary', () => {
    const root = '/Users/alex/a/b/c/d/e/f/g/h'
    for (const c of pathCrumbs(root, HOME)) expect(root === c.path || root.startsWith(`${c.path}/`) || c.path === '/').toBe(true)
  })
})

describe('canClimbTo', () => {
  it.each([
    ['/Users/alex/dev', true],
    ['/Users/alex', false],
    ['/Users/alex/', false],
    ['/Users', false],
    ['/', false],
    ['/Volumes', false],
    ['/Volumes/', false],
    ['/Volumes/Backup', true],
    ['/Users/alex2', true],
    ['/opt', true],
    ['/Users/alex/../bob', false],
  ])('%s: %s', (path, want) => {
    expect(canClimbTo(path, HOME)).toBe(want)
  })
})

describe('crumbItems', () => {
  const links = (root: string) => crumbItems(root, HOME).flatMap((i) => (i.kind === 'more' ? i.hidden : [i])).map((c) => [c.label, c.link])
  it.each([
    ['under home: ~ is text', '/Users/alex/dev/margin', [['~', false], ['dev', true], ['margin', false]]],
    ['home itself', '/Users/alex', [['~', false]]],
    ['above home', '/Users', [['/', false], ['Users', false]]],
    ['a sibling of home', '/Users/alex2/dev', [['/', false], ['Users', false], ['alex2', true], ['dev', false]]],
    ['a volume', '/Volumes/Backup/a/b/c', [['/', false], ['Volumes', false], ['Backup', true], ['a', true], ['b', true], ['c', false]]],
  ])('%s', (_name, root, want) => {
    expect(links(root)).toEqual(want)
  })

  it.each([
    ['four folders show in full', '/Users/alex/dev/personal/margin', ['~', 'dev', 'personal', 'margin']],
    ['five collapse the middle into ...', '/Users/alex/dev/worktrees/margin/files', ['~', '...', 'margin', 'files']],
    ['the disk root alone', '/', ['/']],
  ])('%s', (_name, root, want) => {
    expect(labels(crumbItems(root, HOME))).toEqual(want)
  })

  it('keeps every hidden folder, in order, in the ... menu', () => {
    const items = crumbItems('/Users/alex/a/b/c/d/e', HOME)
    expect(labels(items)).toEqual(['~', '...', 'd', 'e'])
    const more = items[1]
    expect(more.kind === 'more' && more.hidden.map((c) => c.path)).toEqual(['/Users/alex/a', '/Users/alex/a/b', '/Users/alex/a/b/c'])
  })

  it('a very long path still shows four entries and loses no folder', () => {
    const names = Array.from({ length: 60 }, (_, i) => `folder-${i}`)
    const root = `/Volumes/Disk/${names.join('/')}`
    const items = crumbItems(root, HOME)
    expect(items).toHaveLength(4)
    const flat = items.flatMap((i) => (i.kind === 'more' ? i.hidden.map((c) => c.path) : [i.path]))
    expect(flat).toEqual(pathCrumbs(root, HOME).map((c) => c.path))
  })

  it('marks only the last folder as current', () => {
    for (const root of ['/', HOME, '/Users/alex/dev', '/Users/alex/a/b/c/d/e']) {
      const crumbs = crumbItems(root, HOME).filter((i) => i.kind === 'crumb')
      expect(crumbs.map((c) => c.current)).toEqual(crumbs.map((_, i) => i === crumbs.length - 1))
    }
  })
})

describe('parentDir and the .. row', () => {
  it.each([
    ['/Users/alex/dev', '/Users/alex'],
    ['/Users', '/'],
    ['/Users/alex/dev/', '/Users/alex'],
    ['/Volumes/x/y', '/Volumes/x'],
    ['/', null],
    ['/Users/alex/../bob', null],
    ['relative/path', null],
  ])('the folder above %s is %s', (root, want) => {
    expect(parentDir(root)).toBe(want)
  })

  it.each([
    ['/Users/alex/dev/margin', '/Users/alex/dev'],
    ['/Users/alex/dev', null],
    ['/Users/alex', null],
    ['/Users', null],
    ['/Users/alex2/dev', '/Users/alex2'],
    ['/Users/alex2', null],
    ['/Volumes/Backup/photos', '/Volumes/Backup'],
    ['/Volumes/Backup', null],
    ['/opt/tools', '/opt'],
    ['/opt', null],
    ['/', null],
  ])('going up from %s reaches %s; the .. row shows only when it reaches somewhere', (root, want) => {
    expect(upTarget(root, HOME)).toBe(want)
    expect(showsUpRow(root, HOME)).toBe(want !== null)
  })

  it('while home is unknown nothing is reachable', () => {
    expect(upTarget('/Users/alex/dev/margin', null)).toBeNull()
    expect(showsUpRow('/opt/tools', null)).toBe(false)
  })

  it('going up repeatedly stops at /', () => {
    let at: string | null = '/Users/alex/dev/margin'
    const seen: string[] = []
    while (at !== null) {
      seen.push(at)
      at = parentDir(at)
    }
    expect(seen).toEqual(['/Users/alex/dev/margin', '/Users/alex/dev', '/Users/alex', '/Users', '/'])
  })

  it.each([
    [0, true],
    [1, true],
    [2, false],
    [3, false],
  ])('a click with detail %i goes up: %s', (detail, want) => {
    expect(upRowGoes(detail)).toBe(want)
  })
})

describe('isGoUpKey', () => {
  const key = (over: Partial<Parameters<typeof isGoUpKey>[0]> = {}) => ({
    key: 'ArrowUp', metaKey: true, shiftKey: false, altKey: false, ctrlKey: false, ...over,
  })
  it.each([
    ['Cmd-Up outside a field', key(), false, true],
    ['Cmd-Up in a text field', key(), true, false],
    ['plain Up', key({ metaKey: false }), false, false],
    ['Cmd-Shift-Up', key({ shiftKey: true }), false, false],
    ['Cmd-Option-Up', key({ altKey: true }), false, false],
    ['Ctrl-Cmd-Up', key({ ctrlKey: true }), false, false],
    ['Cmd-Down', key({ key: 'ArrowDown' }), false, false],
  ])('%s', (_name, e, inText, want) => {
    expect(isGoUpKey(e, inText)).toBe(want)
  })
})

describe('focusStep', () => {
  it.each([
    [1, 'ArrowLeft', 4, 'row', 0],
    [0, 'ArrowLeft', 4, 'row', 0],
    [2, 'ArrowRight', 4, 'row', 3],
    [3, 'ArrowRight', 4, 'row', 3],
    [2, 'Home', 4, 'row', 0],
    [0, 'End', 4, 'row', 3],
    [1, 'ArrowUp', 3, 'row', null],
    [1, 'ArrowUp', 3, 'column', 0],
    [1, 'ArrowDown', 3, 'column', 2],
    [1, 'ArrowLeft', 3, 'column', null],
    [0, 'Enter', 3, 'row', null],
    [0, 'End', 0, 'row', null],
  ] as const)('from %i, %s in %i %s items goes to %s', (index, k, count, axis, want) => {
    expect(focusStep(index, k, count, axis)).toBe(want)
  })
})

describe('canonicalRoot', () => {
  it.each([
    ['/', '/'],
    ['//', '/'],
    ['/a/b/', '/a/b'],
    ['/a/b', '/a/b'],
    ['/a/../b', null],
    ['a/b', null],
  ])('%s is %s', (path, want) => {
    expect(canonicalRoot(path)).toBe(want)
  })
})

describe('goUpOnKey', () => {
  class FakeElement {
    tagName = 'DIV'
    isContentEditable = false
  }
  vi.stubGlobal('HTMLElement', FakeElement)
  const el = (over: Partial<FakeElement> = {}) => Object.assign(new FakeElement(), over)
  const press = (target: unknown, over: Record<string, unknown> = {}) => ({
    key: 'ArrowUp', metaKey: true, shiftKey: false, altKey: false, ctrlKey: false, target: target as EventTarget,
    preventDefault: vi.fn(), ...over,
  })

  it.each([
    ['the tree', el(), true],
    ['a row button', el({ tagName: 'BUTTON' }), true],
    ['the rename or new-name field', el({ tagName: 'INPUT' }), false],
    ['the note editor', el({ tagName: 'TEXTAREA' }), false],
    ['a select', el({ tagName: 'SELECT' }), false],
    ['an editable element', el({ isContentEditable: true }), false],
  ])('Cmd-Up with focus on %s goes up: %s', (_name, target, want) => {
    const goUp = vi.fn()
    const e = press(target)
    expect(goUpOnKey(e, goUp)).toBe(want)
    expect(goUp).toHaveBeenCalledTimes(want ? 1 : 0)
    expect(e.preventDefault).toHaveBeenCalledTimes(want ? 1 : 0)
  })

  it('other keys pass through untouched', () => {
    const goUp = vi.fn()
    for (const over of [{ key: 'ArrowDown' }, { metaKey: false }, { key: '[' }, { shiftKey: true }]) {
      const e = press(el(), over)
      expect(goUpOnKey(e, goUp)).toBe(false)
      expect(e.preventDefault).not.toHaveBeenCalled()
    }
    expect(goUp).not.toHaveBeenCalled()
  })
})
