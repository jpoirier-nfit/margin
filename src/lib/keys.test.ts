import { expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
vi.stubGlobal('HTMLElement', class {})
vi.mock('../panes/ViewerPane', () => ({ Body: () => null }))
const { isBind, KEYBINDS } = await import('./keys')
const { quickLookKey } = await import('../QuickLook')

const press = (key: string, more: object = {}) =>
  ({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false, target: null, ...more }) as unknown as KeyboardEvent

it('Space is the clear key and Shift+Space the Quick Look key, with no other modifier', () => {
  expect(isBind(press(' '), KEYBINDS.clearMarks)).toBe(true)
  expect(isBind(press(' '), KEYBINDS.quickLook)).toBe(false)
  expect(isBind(press(' ', { shiftKey: true }), KEYBINDS.quickLook)).toBe(true)
  expect(isBind(press(' ', { shiftKey: true }), KEYBINDS.clearMarks)).toBe(false)
  for (const mod of ['metaKey', 'ctrlKey', 'altKey', 'repeat']) expect(isBind(press(' ', { [mod]: true }), KEYBINDS.clearMarks)).toBe(false)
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
