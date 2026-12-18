import { describe, expect, it } from 'vitest'
import { choose, closedNav, itemAt, menuKey, openNav, type MenuEntry, type MenuNav } from './menuNav'

const item = (id: string, extra: object = {}): MenuEntry => ({ kind: 'item', id, label: id, ...extra })
const ENTRIES: MenuEntry[] = [
  { kind: 'heading', text: 'Head' },
  item('a'),
  item('off', { disabled: true }),
  { kind: 'sep' },
  item('b', { sub: [item('s1'), item('s2', { disabled: true }), item('s3', { onRemove: () => undefined })] }),
  item('toggle', { checked: true, keepOpen: true }),
  { kind: 'note', text: 'footer' },
]
const open = openNav(ENTRIES)
const at = (index: number): MenuNav => ({ ...open, index })
const key = (nav: MenuNav, k: string) => menuKey(nav, ENTRIES, k)

describe('opening a menu', () => {
  it('focuses the first enabled item, skipping headings', () => {
    expect(open).toEqual({ open: true, index: 0, sub: null, subIndex: -1 })
    expect(itemAt(ENTRIES, [open.index])?.id).toBe('a')
  })

  it('focuses nothing when every item is disabled', () => {
    expect(openNav([item('x', { disabled: true })]).index).toBe(-1)
  })

  it('ignores keys while closed', () => {
    expect(key(closedNav, 'ArrowDown')).toBeNull()
  })
})

describe('moving with the keys', () => {
  it.each([
    ['ArrowDown from a skips the disabled item', 0, 'ArrowDown', 2],
    ['ArrowDown from the last wraps to the first', 3, 'ArrowDown', 0],
    ['ArrowUp from the first wraps to the last', 0, 'ArrowUp', 3],
    ['ArrowUp from b skips the disabled item', 2, 'ArrowUp', 0],
    ['Home goes to the first', 3, 'Home', 0],
    ['End goes to the last', 0, 'End', 3],
  ])('%s', (_what, from, k, to) => expect(key(at(from), k)?.nav.index).toBe(to))

  it('leaves other keys to the page', () => {
    expect(key(open, 'x')).toBeNull()
  })
})

describe('closing', () => {
  it('Esc closes and gives focus back to the button', () => {
    expect(key(at(2), 'Escape')).toEqual({ nav: closedNav, focusButton: true })
  })

  it('Tab closes and lets focus move on', () => {
    expect(key(open, 'Tab')).toEqual({ nav: closedNav })
  })
})

describe('choosing', () => {
  it.each(['Enter', ' '])('%s runs a plain item, closes the menu and focuses the button', (k) => {
    expect(key(open, k)).toEqual({ nav: closedNav, run: [0], focusButton: true })
  })

  it('a toggle runs and the menu stays open on it', () => {
    expect(key(at(3), 'Enter')).toEqual({ nav: at(3), run: [3] })
  })

  it('a disabled item does nothing', () => {
    expect(choose(open, ENTRIES, [1])).toEqual({ nav: open })
  })

  it('an item with a submenu opens it instead of running', () => {
    expect(key(at(2), 'Enter')).toEqual({ nav: { ...at(2), sub: 2, subIndex: 0 } })
  })
})

describe('submenus', () => {
  const inSub = (subIndex: number): MenuNav => ({ ...at(2), sub: 2, subIndex })

  it('Right opens the submenu of the focused item, and does nothing on a plain item', () => {
    expect(key(at(2), 'ArrowRight')?.nav).toEqual(inSub(0))
    expect(key(open, 'ArrowRight')?.nav).toEqual(open)
  })

  it('moves inside the submenu, skipping disabled rows and wrapping', () => {
    expect(key(inSub(0), 'ArrowDown')?.nav.subIndex).toBe(2)
    expect(key(inSub(2), 'ArrowDown')?.nav.subIndex).toBe(0)
    expect(key(inSub(0), 'ArrowUp')?.nav.subIndex).toBe(2)
    expect(key(inSub(2), 'Home')?.nav.subIndex).toBe(0)
    expect(key(inSub(0), 'End')?.nav.subIndex).toBe(2)
  })

  it.each(['ArrowLeft', 'Escape'])('%s leaves the submenu, back on its item, and the menu stays open', (k) => {
    expect(key(inSub(2), k)).toEqual({ nav: { ...at(2), sub: null, subIndex: -1 } })
  })

  it('Enter runs a submenu row by its path and closes everything', () => {
    expect(key(inSub(2), 'Enter')).toEqual({ nav: closedNav, run: [2, 2], focusButton: true })
    expect(itemAt(ENTRIES, [2, 2])?.id).toBe('s3')
  })

  it('Delete removes a row that can be removed, and nothing else', () => {
    expect(key(inSub(2), 'Delete')).toEqual({ nav: inSub(2), remove: [2, 2] })
    expect(key(inSub(0), 'Backspace')).toEqual({ nav: inSub(0) })
    expect(key(open, 'Delete')).toEqual({ nav: open })
  })

  it('Tab closes from inside a submenu too', () => {
    expect(key(inSub(0), 'Tab')).toEqual({ nav: closedNav })
  })
})
