/** Runs file operations from the tree: the session undo/redo stack, the cut/copy clipboard, each files
 *  pane's selection, the inline rename, the conflict question and the toast. The operations themselves
 *  are `runFileAction` in `api.ts`. */

import { useSyncExternalStore } from 'react'
import { api, runFileAction } from './api'
import { findConflicts, resolveConflicts, transferAction, type AskResult } from './conflicts'
import { paste, UndoStack, type Clipboard, type FileAction, type OpRecord } from './fileOps'
import { allSkipped, describe, errorText } from './opText'
import { getSettings } from './settingsStore'
import { expand, followMoves, onFsChanged, pruneMissingTabs } from './store'
import { emptySelection, parentOf, type TreeSelection } from './treeSelection'

export interface Toast {
  id: number
  text: string
  kind: 'done' | 'undone' | 'error'
  /** The button the toast offers. */
  offer: 'undo' | 'redo' | null
}

export interface ConflictQuestion {
  source: string
  destDir: string
  remaining: number
  answer: (r: AskResult) => void
}

export interface FileOpsState {
  clipboard: Clipboard | null
  toast: Toast | null
  conflict: ConflictQuestion | null
  /** Selection of each files pane, by pane id. */
  selections: Record<string, TreeSelection>
  /** The row being renamed inline. */
  renaming: { pane: string; path: string } | null
  undoLabel: string | null
  redoLabel: string | null
  busy: boolean
}

export const TOAST_MS = 8000
const ERROR_TOAST_MS = 14000

const stack = new UndoStack()
let state: FileOpsState = {
  clipboard: null, toast: null, conflict: null, selections: {}, renaming: null, undoLabel: null, redoLabel: null, busy: false,
}
const listeners = new Set<() => void>()
let toastTimer: ReturnType<typeof setTimeout> | undefined
let toastSeq = 0

function set(patch: Partial<FileOpsState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export const getFileOps = () => state

export function useFileOps(): FileOpsState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

const run = (a: FileAction, root: string) => runFileAction(root, a, getSettings().fileOps)

const labels = () => ({
  undoLabel: stack.nextUndo ? describe(stack.nextUndo.action, stack.nextUndo.record) : null,
  redoLabel: stack.nextRedo ? describe(stack.nextRedo.action, stack.nextRedo.record) : null,
})

export function showToast(text: string, kind: Toast['kind'], offer: Toast['offer'] = null) {
  clearTimeout(toastTimer)
  const id = ++toastSeq
  set({ toast: { id, text, kind, offer } })
  toastTimer = setTimeout(() => state.toast?.id === id && set({ toast: null }), kind === 'error' ? ERROR_TOAST_MS : TOAST_MS)
}

export const dismissToast = () => set({ toast: null })

export const selectionOf = (s: FileOpsState, pane: string) => s.selections[pane] ?? emptySelection
export const setSelection = (pane: string, sel: TreeSelection) => set({ selections: { ...state.selections, [pane]: sel } })
export const startRename = (pane: string, path: string) => set({ renaming: { pane, path } })
export const stopRename = () => set({ renaming: null })

/** Every path an operation touched, for the tree refresh. */
function touched(record: OpRecord): string[] {
  return record.items.flatMap((i) => [i.from, i.to, i.replaced?.original]).filter((p): p is string => !!p)
}

/** Refreshes the tree and keeps the app's paths in step after an operation, its undo or its redo. */
function settle(record: OpRecord, pane: string | null) {
  const pairs = record.items
    .filter((i) => i.from && i.to && i.outcome !== 'skipped' && (record.kind === 'move' || record.kind === 'rename' || record.kind === 'restore'))
    .map((i): [string, string] => [i.from!, i.to!])
  if (record.kind !== 'restore') followMoves(pairs)
  onFsChanged(touched(record))
  if (record.kind === 'trash' || record.kind === 'move' || record.kind === 'rename') void pruneMissingTabs()
  const results = record.items.map((i) => i.to).filter((p): p is string => !!p)
  if (pane && record.kind !== 'trash' && results.length) {
    results.forEach((p) => expand(parentOf(p)))
    setSelection(pane, { paths: results, anchor: results[0] })
  }
}

/** Runs `action` in `root`, records it for Undo and shows what happened. `pane` gets the results selected.
 *  A failure shows the backend's text in the toast, unless `quiet` (the caller shows it inline), and rejects. */
export async function perform(root: string, action: FileAction, pane: string | null = null, quiet = false): Promise<OpRecord> {
  set({ busy: true })
  try {
    const record = await run(action, root)
    const done = record.items.filter((i) => i.to !== null).length
    if (done === 0) {
      showToast(allSkipped(record.items.length), 'done')
      return record
    }
    stack.push(action, record, root)
    set(labels())
    settle(record, pane)
    showToast(describe(action, record), 'done', 'undo')
    return record
  } catch (e) {
    onFsChanged([])
    if (!quiet) showToast(errorText(e), 'error')
    throw e
  } finally {
    set({ busy: false })
  }
}

/** Asks the conflict dialog about one item. */
const ask = (destDir: string) => (source: string, remaining: number) =>
  new Promise<AskResult>((resolve) =>
    set({ conflict: { source, destDir, remaining, answer: (r) => { set({ conflict: null }); resolve(r) } } }),
  )

/** Moves or copies `sources` into `destDir`, asking about each name that is taken there. */
export async function transfer(root: string, op: 'move' | 'copy', sources: string[], destDir: string, pane: string | null) {
  let existing: string[] = []
  try {
    existing = (await api.listDir(destDir, false)).map((e) => e.name)
  } catch {
    // the backend reports a missing folder when the operation runs
  }
  const answers = await resolveConflicts(findConflicts(sources, destDir, existing), ask(destDir))
  if (!answers) return null
  const action = transferAction(op, sources, destDir, answers)
  if (!action) {
    showToast(allSkipped(sources.length), 'done')
    return null
  }
  return perform(root, action, pane).catch(() => null)
}

export function setClipboard(mode: Clipboard['mode'], paths: string[]) {
  if (paths.length) set({ clipboard: { mode, paths: [...paths] } })
}

/** Pastes the clipboard into `destDir`: a cut moves and is used up, a copy copies and stays. */
export async function pasteInto(root: string, destDir: string, pane: string | null) {
  const plan = paste(state.clipboard, destDir, 'keep_both')
  if (!plan || (plan.action.op !== 'move' && plan.action.op !== 'copy')) return
  const record = await transfer(root, plan.action.op, plan.action.sources, destDir, pane)
  if (record && plan.next === null) set({ clipboard: null })
}

async function step(which: 'undo' | 'redo') {
  const entry = which === 'undo' ? stack.nextUndo : stack.nextRedo
  if (!entry || state.busy) return
  const label = describe(entry.action, entry.record)
  set({ busy: true })
  try {
    if (which === 'undo') {
      await stack.undo(run)
      // Settle on the record of what undo did: the reverse moves, put-backs and trashings.
      onFsChanged(touched(entry.record))
      const back = entry.record.items
        .filter((i) => i.from && i.to && (entry.record.kind === 'move' || entry.record.kind === 'rename'))
        .map((i): [string, string] => [i.to!, i.from!])
      followMoves(back)
      void pruneMissingTabs()
      showToast(`Undid: ${label}`, 'undone', 'redo')
    } else {
      await stack.redo(run)
      const again = stack.nextUndo!
      settle(again.record, null)
      showToast(describe(again.action, again.record), 'done', 'undo')
    }
  } catch (e) {
    onFsChanged([])
    showToast(`Could not ${which} "${label}": ${errorText(e)}`, 'error')
  } finally {
    set({ busy: false, ...labels() })
  }
}

export const undo = () => step('undo')
export const redo = () => step('redo')
