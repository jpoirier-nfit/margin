/** One-line descriptions of file operations, for the toast and the Undo and Redo labels. */

import type { FileAction, OpRecord } from './fileOps'
import { nameOf, parentOf } from './treeSelection'

const items = (n: number, one: string) => (n === 1 ? `"${one}"` : `${n} items`)

/** What an action did, in the past tense: `Moved 3 items to "docs"`, `Renamed "a.md" to "b.md"`. */
export function describe(action: FileAction, record: OpRecord): string {
  const done = record.items.filter((i) => i.to !== null)
  const skipped = record.items.length - done.length
  const first = nameOf(done[0]?.from ?? done[0]?.to ?? record.items[0]?.from ?? '')
  const tail = skipped ? `, skipped ${skipped}` : ''
  if (action.op === 'batch') return action.actions[0] ? describe(action.actions[0], record) : 'Changed files'
  switch (action.op) {
    case 'move':
      return `Moved ${items(done.length, first)} to "${nameOf(action.destDir)}"${tail}`
    case 'copy':
      if (action.sources.every((s) => parentOf(s) === action.destDir)) return `Duplicated ${items(done.length, first)}${tail}`
      return `Copied ${items(done.length, first)} to "${nameOf(action.destDir)}"${tail}`
    case 'duplicate':
      return `Duplicated "${nameOf(action.path)}"`
    case 'rename':
      return `Renamed "${nameOf(action.path)}" to "${action.newName.trim()}"`
    case 'createFolder':
      return `Created the folder "${nameOf(done[0]?.to ?? action.name)}"`
    case 'createFile':
      return `Created "${nameOf(done[0]?.to ?? action.name)}"`
    case 'trash':
      return `Moved ${items(done.length, first)} to the Trash`
    default:
      return 'Changed files'
  }
}

/** The text of a toast shown when nothing was done because every item was skipped. */
export const allSkipped = (n: number) => (n === 1 ? 'Skipped 1 item' : `Skipped ${n} items`)

/** The backend's error text, without the "Error: " a rejected invoke can carry, and with its codes in words. */
export function errorText(e: unknown): string {
  const text = String(e).replace(/^Error: /, '')
  return text === 'DESTINATION_EXISTS' ? 'Something with that name already exists where it came from.' : text
}

/** The conflict dialog's title; it says when the item already there is left out of the tree. */
export function conflictTitle(source: string, destDir: string, existingHidden: boolean, showHiddenInTree: boolean): string {
  const note = existingHidden && !showHiddenInTree ? ' (hidden in the tree)' : ''
  return `"${nameOf(source)}" already exists in "${nameOf(destDir)}"${note}`
}
