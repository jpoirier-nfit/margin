import { useEffect, useState } from 'react'
import type { MenuReplacement } from './lib/closeTab'
import { dismissToast, getFileOps, redo, setSelection, undo, useFileOps } from './lib/fileOpsStore'
import { useHidden } from './lib/hiddenStore'
import { isTextEntry, isWebContent } from './lib/keys'
import { conflictTitle } from './lib/opText'
import { getSettings, useSettings } from './lib/settingsStore'
import { undoKey } from './lib/treeMenu'
import { selectAll } from './lib/treeSelection'

/** The files pane holding keyboard focus, or null. */
export function focusedTreePane(): string | null {
  const el = document.activeElement
  return el instanceof HTMLElement ? (el.closest<HTMLElement>('[data-tree-pane]')?.dataset.treePane ?? null) : null
}

/** The rows a files pane shows, in tree order. */
export function visibleRows(pane: string): string[] {
  const tree = document.querySelector(`[data-tree-pane="${CSS.escape(pane)}"]`)
  return tree ? [...tree.querySelectorAll<HTMLElement>('[data-path]')].map((el) => el.dataset.path!) : []
}

// The keydown handler and the native menu item can both see one press; the second within this window is the same press.
const fired: Record<string, number> = {}
function once(cmd: string, run: () => void) {
  const now = Date.now()
  if (now - (fired[cmd] ?? 0) < 150) return
  fired[cmd] = now
  run()
}

/** Undo, Redo and Select All from the Edit menu: a text field keeps its own, the tree gets file undo and its rows, and
 *  a web pane with focus gets nothing, so no file operation is undone while a page is in use. */
export function editCommand(cmd: 'undo' | 'redo' | 'selectAll') {
  if (isWebContent(document.activeElement)) return
  const inText = isTextEntry(document.activeElement)
  if (inText || !getSettings().fileOps.master) return void document.execCommand(cmd)
  if (cmd === 'selectAll') {
    const pane = focusedTreePane()
    return pane ? once('selectAll', () => setSelection(pane, selectAll(visibleRows(pane)))) : void document.execCommand(cmd)
  }
  once(cmd, () => void (cmd === 'undo' ? undo() : redo()))
}

/** Edit menu items swapped in at launch so Cmd-Z, Cmd-Shift-Z and Cmd-A reach the tree. */
export const EDIT_MENU: Record<string, MenuReplacement> = {
  Undo: { id: 'edit-undo', text: 'Undo', accelerator: 'CmdOrCtrl+Z', action: () => editCommand('undo') },
  Redo: { id: 'edit-redo', text: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', action: () => editCommand('redo') },
  'Select All': { id: 'edit-select-all', text: 'Select All', accelerator: 'CmdOrCtrl+A', action: () => editCommand('selectAll') },
}

/** Cmd-Z and Cmd-Shift-Z undo and redo file operations, except while a text field has focus. */
export function useFileOpsShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!getSettings().fileOps.master) return
      const cmd = undoKey(e, isTextEntry(document.activeElement))
      if (!cmd) return
      e.preventDefault()
      once(cmd, () => void (cmd === 'undo' ? undo() : redo()))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export function FileOpsToast() {
  const { toast, busy } = useFileOps()
  const { fileOps } = useSettings()
  if (!toast || !fileOps.master) return null
  return (
    <div className={`toast toast-${toast.kind}`} role="status">
      <span className="toast-text">{toast.text}</span>
      {toast.offer && (
        <button disabled={busy} onClick={() => void (toast.offer === 'undo' ? undo() : redo())}>
          {toast.offer === 'undo' ? 'Undo' : 'Redo'}
        </button>
      )}
      <button className="toast-x" title="Dismiss" onClick={dismissToast}>x</button>
    </div>
  )
}

/** Asks what to do when a moved or copied item's name is taken in the destination. */
export function ConflictDialog() {
  const { conflict } = useFileOps()
  const { showInTree } = useHidden()
  const [all, setAll] = useState(false)
  useEffect(() => {
    if (!conflict) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && getFileOps().conflict?.answer({ answer: 'cancel', all: false })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [conflict])
  if (!conflict) return null
  const answer = (a: 'replace' | 'keep_both' | 'skip' | 'cancel') => {
    conflict.answer({ answer: a, all })
    setAll(false)
  }
  return (
    <div className="modal-center">
      <div className="conflict" role="dialog" aria-modal="true" aria-label="Name already exists">
        <div className="conflict-title">{conflictTitle(conflict.source, conflict.destDir, conflict.existingHidden, showInTree)}</div>
        <div className="dim conflict-help">
          Replace moves the existing item to the Trash, so Undo can bring it back. Keep both adds a number to the new name.
        </div>
        {conflict.remaining > 0 && (
          <label className="conflict-all">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            Do this for the other {conflict.remaining === 1 ? 'conflict' : `${conflict.remaining} conflicts`}
          </label>
        )}
        <div className="conflict-actions">
          <button className="link" onClick={() => answer('cancel')}>Cancel</button>
          <span className="spacer" />
          <button onClick={() => answer('skip')}>Skip</button>
          <button onClick={() => answer('replace')}>Replace</button>
          <button className="primary" autoFocus onClick={() => answer('keep_both')}>Keep both</button>
        </div>
      </div>
    </div>
  )
}
