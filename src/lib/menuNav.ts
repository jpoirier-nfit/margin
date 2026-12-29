/** Drop-down menus as data, and their keyboard rules. Pure; `DropMenu` in ViewMenus.tsx renders and runs them. */

export interface MenuItem {
  kind: 'item'
  id: string
  label: string
  /** A shortcut shown at the right, such as "Cmd-T". */
  hint?: string
  /** A short tag after the label, such as "open". */
  tag?: string
  /** Set for a toggle: the item is a checkbox. */
  checked?: boolean
  /** Marks the entry that is in use now, such as the current root. */
  current?: boolean
  /** Full text for the tooltip. */
  title?: string
  /** A toggle stays open after it is chosen so several can be changed. */
  keepOpen?: boolean
  disabled?: boolean
  onSelect?: (how: { alt: boolean }) => void
  /** Offered as an x on the row and as Delete or Backspace. */
  onRemove?: () => void
  removeLabel?: string
  sub?: MenuEntry[]
}

export type MenuEntry = MenuItem | { kind: 'sep' } | { kind: 'heading'; text: string } | { kind: 'note'; text: string }

export const itemsOf = (entries: MenuEntry[]): MenuItem[] => entries.filter((e): e is MenuItem => e.kind === 'item')

/** Which item has focus: `index` in the menu, and `subIndex` in the submenu of item `sub` when one is open. */
export interface MenuNav {
  open: boolean
  index: number
  sub: number | null
  subIndex: number
}

export const closedNav: MenuNav = { open: false, index: -1, sub: null, subIndex: -1 }

const enabled = (items: MenuItem[]) => items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0)

/** The next enabled item from `from` in `step` direction, wrapping; -1 when none is enabled. */
function step(items: MenuItem[], from: number, by: 1 | -1): number {
  const on = enabled(items)
  if (on.length === 0) return -1
  for (let k = 1; k <= items.length; k++) {
    const i = (((from + by * k) % items.length) + items.length) % items.length
    if (on.includes(i)) return i
  }
  return -1
}

const first = (items: MenuItem[]) => enabled(items)[0] ?? -1
const last = (items: MenuItem[]) => enabled(items).slice(-1)[0] ?? -1

export const openNav = (entries: MenuEntry[]): MenuNav => ({ open: true, index: first(itemsOf(entries)), sub: null, subIndex: -1 })

/** Opens the submenu of item `index`, focus on its first enabled item. */
export const openSub = (nav: MenuNav, entries: MenuEntry[], index: number): MenuNav => {
  const sub = itemsOf(itemsOf(entries)[index]?.sub ?? [])
  return { ...nav, index, sub: index, subIndex: first(sub) }
}

/** What a chosen item does: its own action, and whether the menu closes and focus goes back to the button. */
export interface MenuOutcome {
  nav: MenuNav
  /** The item to run, by path: [index] or [index, subIndex]. */
  run?: number[]
  remove?: number[]
  /** Focus goes back to the menu button. */
  focusButton?: boolean
}

/** The item at `path`, if any. */
export function itemAt(entries: MenuEntry[], path: number[]): MenuItem | undefined {
  const top = itemsOf(entries)[path[0]]
  return path.length === 1 ? top : itemsOf(top?.sub ?? [])[path[1]]
}

/** Choosing the item at `path`: an item with a submenu opens it; a toggle keeps the menu open; anything else closes it. */
export function choose(nav: MenuNav, entries: MenuEntry[], path: number[]): MenuOutcome {
  const it = itemAt(entries, path)
  if (!it || it.disabled) return { nav }
  if (path.length === 1 && it.sub) return { nav: openSub(nav, entries, path[0]) }
  if (it.keepOpen) return { nav: path.length === 1 ? { ...nav, index: path[0] } : { ...nav, subIndex: path[1] }, run: path }
  return { nav: closedNav, run: path, focusButton: true }
}

/** Removing the row at `path`: the focus stays at the same place, or on the row before when the last one goes, so the
 *  menu keeps the keyboard. Nothing happens for a row that cannot be removed or when no row is focused. */
export function removeAt(nav: MenuNav, entries: MenuEntry[], path: number[]): MenuOutcome {
  const it = path.every((i) => i >= 0) ? itemAt(entries, path) : undefined
  if (!it?.onRemove) return { nav }
  const level = path.length === 1 ? itemsOf(entries) : itemsOf(itemsOf(entries)[path[0]]?.sub ?? [])
  const at = Math.min(path[path.length - 1], level.length - 2)
  const next = path.length === 1 ? { ...nav, index: at } : { ...nav, subIndex: at }
  return { nav: next, remove: path }
}

/** An open menu whose rows changed by themselves: the focus stays on the row `id`, or at the same place when that row
 *  is gone. The same object when nothing moves. */
export function followRow(nav: MenuNav, entries: MenuEntry[], id: string | undefined): MenuNav {
  const items = itemsOf(entries)
  if (!nav.open || nav.sub !== null || id === undefined || items[nav.index]?.id === id) return nav
  const at = items.findIndex((it) => it.id === id)
  return { ...nav, index: at >= 0 ? at : Math.min(nav.index, items.length - 1) }
}

/** One key press in an open menu. Arrows move, Home and End jump, Right opens a submenu and Left or Esc leaves it,
 *  Enter or Space chooses, Delete removes, Esc closes and Tab closes without taking focus back. */
export function menuKey(nav: MenuNav, entries: MenuEntry[], key: string): MenuOutcome | null {
  if (!nav.open) return null
  const top = itemsOf(entries)
  if (nav.sub !== null) {
    const sub = itemsOf(top[nav.sub]?.sub ?? [])
    switch (key) {
      case 'ArrowDown': return { nav: { ...nav, subIndex: step(sub, nav.subIndex, 1) } }
      case 'ArrowUp': return { nav: { ...nav, subIndex: step(sub, nav.subIndex, -1) } }
      case 'Home': return { nav: { ...nav, subIndex: first(sub) } }
      case 'End': return { nav: { ...nav, subIndex: last(sub) } }
      case 'ArrowLeft':
      case 'Escape': return { nav: { ...nav, sub: null, subIndex: -1 } }
      case 'Enter':
      case ' ': return nav.subIndex < 0 ? { nav } : choose(nav, entries, [nav.sub, nav.subIndex])
      case 'Delete':
      case 'Backspace': return removeAt(nav, entries, [nav.sub, nav.subIndex])
      case 'Tab': return { nav: closedNav }
      default: return null
    }
  }
  switch (key) {
    case 'ArrowDown': return { nav: { ...nav, index: step(top, nav.index, 1) } }
    case 'ArrowUp': return { nav: { ...nav, index: step(top, nav.index, -1) } }
    case 'Home': return { nav: { ...nav, index: first(top) } }
    case 'End': return { nav: { ...nav, index: last(top) } }
    case 'ArrowRight': return top[nav.index]?.sub && !top[nav.index].disabled ? { nav: openSub(nav, entries, nav.index) } : { nav }
    case 'Enter':
    case ' ': return nav.index < 0 ? { nav } : choose(nav, entries, [nav.index])
    case 'Delete':
    case 'Backspace': return removeAt(nav, entries, [nav.index])
    case 'Escape': return { nav: closedNav, focusButton: true }
    case 'Tab': return { nav: closedNav }
    default: return null
  }
}
