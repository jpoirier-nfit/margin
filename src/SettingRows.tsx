import type { ReactNode } from 'react'
import { matcher } from './lib/settingsSearch'

/** One setting in the Settings palette: its name, what it does, and its control at the right. */
export interface SettingRow {
  id: string
  name: string
  help: string
  /** Other words it is found by, on top of its category, name and help. */
  words?: string
  /** Descriptions of things that are reached through this row; it is also found when one of them matches. */
  also?: string[]
  control?: ReactNode
  /** What Return does. None: the row has nothing to change now. */
  run?: () => void
  /** A longer part under the row, opened by its Show button or Return. */
  fold?: ReactNode
  /** The fold is open without asking. */
  unfolded?: boolean
  /** How the last action went. */
  note?: string | null
  /** Why the last change was refused. */
  problem?: string | null
  /** Drawn faded: another switch turns it off. */
  off?: boolean
}

export interface SettingGroup {
  title: string
  /** Shown under the heading while any of the rows is. */
  warning?: ReactNode
  rows: SettingRow[]
}

/** A setting that is on or off. */
export const switchRow = (row: Omit<SettingRow, 'control' | 'run'>, on: boolean, set: (on: boolean) => void): SettingRow => ({
  ...row,
  control: <input id={`setting-${row.id}`} type="checkbox" aria-label={row.name} disabled={row.off} checked={on} onChange={(e) => set(e.target.checked)} />,
  run: row.off ? undefined : () => set(!on),
})

/** The groups with only the rows that match `query`; a group with none is left out. What a row's help says counts only
 *  when no name matches: Return changes the first match, which must not be one that just mentions the words. */
export function foundGroups(groups: SettingGroup[], query: string): SettingGroup[] {
  const match = matcher(query)
  const byName = (g: SettingGroup, r: SettingRow) => match(`${g.title} ${r.name} ${r.words ?? ''}`)
  const named = groups.some((g) => g.rows.some((r) => byName(g, r)))
  const found = (g: SettingGroup, r: SettingRow) =>
    byName(g, r) || (r.also ?? []).some(match) || (!named && match(`${g.title} ${r.name} ${r.words ?? ''} ${r.help}`))
  return groups.map((g) => ({ ...g, rows: g.rows.filter((r) => found(g, r)) })).filter((g) => g.rows.length > 0)
}

/** Where a key press came from, as the palette sees it. */
export type KeyPlace = 'search' | 'field' | 'control' | 'nowhere' | 'outside'

type Press = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing'>

/** What a key does in the palette, or null to leave it alone: a field keeps its keys, and Return on a control works it. */
export function paletteKey(e: Press, place: KeyPlace): 'close' | 'up' | 'down' | 'run' | null {
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null
  if (e.key === 'Escape') return 'close'
  if (place === 'field' || place === 'outside') return null
  if (e.key === 'ArrowUp') return 'up'
  if (e.key === 'ArrowDown') return 'down'
  return e.key === 'Enter' && place !== 'control' && !e.repeat ? 'run' : null
}

/** True for what takes typing or its own arrow keys; a checkbox does neither. */
export const isField = (t: EventTarget | null) => t instanceof Element && t.matches('textarea, select, input:not([type=checkbox])')

export function placeOf(t: EventTarget | null, box: Element | null, search: Element | null): KeyPlace {
  if (t !== null && t === search) return 'search'
  if (!(t instanceof Element) || t === document.body) return 'nowhere'
  if (!box?.contains(t)) return 'outside'
  return isField(t) ? 'field' : 'control'
}
