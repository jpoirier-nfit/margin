import { beforeEach, describe, expect, it, vi } from 'vitest'

const saved: Record<string, string> = {}
vi.stubGlobal('localStorage', { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => void (saved[k] = v) })
vi.stubGlobal('HTMLElement', class {})
vi.mock('../panes/ViewerPane', () => ({ Body: () => null }))
const { bindLabel, bindOf, DEFAULT_KEYBINDS, isBind, parseKeybinds, refuseBind } = await import('./keys')
const { quickLookKey } = await import('../QuickLook')
const { getSettings, setKeybind } = await import('./settingsStore')
const { parseSettings } = await import('./settings')

const press = (key: string, more: object = {}) =>
  ({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false, target: null, ...more }) as unknown as KeyboardEvent
const bind = (key: string, more: object = {}) => bindOf(press(key, more))!

beforeEach(() => {
  setKeybind('clearMarks', { key: 'F18' })
  setKeybind('quickLook', DEFAULT_KEYBINDS.quickLook)
  setKeybind('clearMarks', DEFAULT_KEYBINDS.clearMarks)
})

it('Space is the clear key and Shift+Space the Quick Look key, with no other modifier', () => {
  const { clearMarks, quickLook } = DEFAULT_KEYBINDS
  expect(getSettings().keybinds).toEqual({ clearMarks, quickLook })
  expect(isBind(press(' '), clearMarks)).toBe(true)
  expect(isBind(press(' '), quickLook)).toBe(false)
  expect(isBind(press(' ', { shiftKey: true }), quickLook)).toBe(true)
  expect(isBind(press(' ', { shiftKey: true }), clearMarks)).toBe(false)
  for (const mod of ['metaKey', 'ctrlKey', 'altKey', 'repeat']) expect(isBind(press(' ', { [mod]: true }), clearMarks)).toBe(false)
})

it('Quick Look opens and closes with Shift+Space, closes with Escape and leaves Space alone', () => {
  const shiftSpace = press(' ', { shiftKey: true })
  expect(quickLookKey(shiftSpace, false, '/r/a.md')).toBe(true)
  expect(quickLookKey(shiftSpace, true, '/r/a.md')).toBe(false)
  expect(quickLookKey(shiftSpace, false, null)).toBeNull()
  expect(quickLookKey(press('Escape'), true, '/r/a.md')).toBe(false)
  expect(quickLookKey(press(' '), false, '/r/a.md')).toBeNull()
  expect(quickLookKey(press(' '), true, '/r/a.md')).toBeNull()
})

it.each(['INPUT', 'TEXTAREA'])('a space typed in a %s, with Shift too, never opens Quick Look', (tagName) => {
  const target = Object.assign(new HTMLElement(), { tagName })
  expect(quickLookKey(press(' ', { shiftKey: true, target }), false, '/r/a.md')).toBeNull()
  expect(quickLookKey(press(' ', { target }), false, '/r/a.md')).toBeNull()
})

describe('changing a key', () => {
  it('takes effect at once and is saved', () => {
    expect(setKeybind('quickLook', bind('y', { metaKey: true }))).toBeNull()
    expect(quickLookKey(press('y', { metaKey: true }), false, '/r/a.md')).toBe(true)
    expect(quickLookKey(press(' ', { shiftKey: true }), false, '/r/a.md')).toBeNull()
    expect(parseSettings(saved['margin.settings.v1']).keybinds.quickLook).toEqual(bind('y', { metaKey: true }))
  })

  it.each([
    ["the other key's", bind(' ', { shiftKey: true }), 'Shift-Space is taken by Quick Look.'],
    ['Close', bind('w', { metaKey: true }), 'Cmd-W is taken by closing a tab or pane.'],
    ['Reopen', bind('T', { metaKey: true, shiftKey: true }), 'Cmd-Shift-T is taken by reopening a closed tab.'],
    ['a pinned file', bind('3', { metaKey: true }), 'Cmd-3 is taken by the pinned files.'],
    ['Rename', bind('Enter'), 'Enter is taken by renaming in the tree.'],
    ['the next change', bind('n'), 'N is taken by the next change in a diff.'],
    ['Escape', bind('Escape'), 'Esc is taken by closing what is open.'],
    ['Quit', bind('q', { metaKey: true }), 'Cmd-Q is taken by quitting Margin.'],
  ])('is refused for %s key, with one line saying by what, and nothing changes', (_, b, line) => {
    expect(refuseBind('clearMarks', b, getSettings().keybinds)).toBe(line)
    expect(setKeybind('clearMarks', b)).toBe(line)
    expect(getSettings().keybinds).toEqual(DEFAULT_KEYBINDS)
  })

  it('allows its own key again', () => {
    expect(refuseBind('clearMarks', DEFAULT_KEYBINDS.clearMarks, DEFAULT_KEYBINDS)).toBeNull()
  })

  it('reads a press as a key only once more than a modifier is down', () => {
    for (const key of ['Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Dead', 'Unidentified']) expect(bindOf(press(key))).toBeNull()
    expect(bindLabel(bind('K', { shiftKey: true, ctrlKey: true }))).toBe('Ctrl-Shift-K')
    expect(isBind(press('K', { shiftKey: true }), bind('K', { shiftKey: true }))).toBe(true)
  })
})

describe('saved keys', () => {
  it('fall back to the defaults when missing, garbage, taken or both the same', () => {
    const same = { key: 'j' }
    for (const bad of [undefined, 'x', [], { clearMarks: 'j' }, { clearMarks: { key: 7 } }, { clearMarks: { key: 'w', meta: true } }, { clearMarks: same, quickLook: same }, { clearMarks: { key: ' ', shift: true } }])
      expect(parseKeybinds(bad)).toEqual(DEFAULT_KEYBINDS)
    expect(parseKeybinds({ clearMarks: { key: 'j' } })).toEqual({ ...DEFAULT_KEYBINDS, clearMarks: { key: 'j' } })
  })
})
