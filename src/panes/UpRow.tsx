import type { DragEvent, KeyboardEvent } from 'react'
import { upRowGoes } from '../lib/crumbs'
import { treeKey } from '../lib/treeMenu'

/**
 * A key on the ".." row: Enter or Space goes up. The tree's own keys (rename, Trash, select all, clear) stop here,
 * since the row is not an item; anything else, such as Cmd-Up and the app's shortcuts, carries on.
 */
export function upRowKey(e: KeyboardEvent<HTMLElement>, onUp: () => void) {
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
  if (plain && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault()
    e.stopPropagation()
    onUp()
  } else if (treeKey(e, false)) {
    e.preventDefault()
    e.stopPropagation()
  }
}

/** Nothing can be dropped on the ".." row: the folder above is outside the root. */
export function upRowDragOver(e: DragEvent<HTMLElement>, onNoDrop: () => void) {
  e.stopPropagation()
  e.dataTransfer.dropEffect = 'none'
  onNoDrop()
}

/** The ".." row at the top of a files tree. A click, a double click, Enter or Space goes up one level. Hook-free. */
export function UpRow({ onUp, onNoDrop }: { onUp: () => void; onNoDrop: () => void }) {
  return (
    <div
      className="tree-row tree-up"
      role="button"
      tabIndex={0}
      aria-label="Up to the parent folder"
      title="Up to the parent folder (Cmd-Up)"
      style={{ paddingLeft: 8 }}
      onClick={(e) => upRowGoes(e.detail) && onUp()}
      onKeyDown={(e) => upRowKey(e, onUp)}
      onDragOver={(e) => upRowDragOver(e, onNoDrop)}
    >
      <span className="caret">↑</span>
      <span className="name">..</span>
    </div>
  )
}
