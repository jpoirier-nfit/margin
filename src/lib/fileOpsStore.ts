/** Runs file operations from the tree: the session undo/redo stack, the cut/copy clipboard, each files
 *  pane's selection, the inline rename, the conflict question and the toast. The operations themselves
 *  are `runFileAction` in `api.ts`. */

import { useSyncExternalStore } from 'react'
import { api, runFileAction } from './api'
import { findConflicts, resolveConflicts, transferAction, type AskResult } from './conflicts'
import {
  changedSince, inverse, madeByAction, notesTouched, paste, UndoStack, type Clipboard, type FileAction, type OpRecord,
  type RunAction, type Stamps,
} from './fileOps'
import { flushNotes } from './noteSaver'
import { allSkipped, describe, errorText } from './opText'
import { getSettings } from './settingsStore'
import { expand, followMoves, getApp, onFsChanged, pruneMissingTabs } from './store'
import { emptySelection, nameOf, parentOf, topLevel, type TreeSelection } from './treeSelection'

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
  /** The item already there matches a hidden-file pattern, so the tree may not show it. */
  existingHidden: boolean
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
  /** What the owner's operations made this session (created, pasted, moved, renamed, duplicated), newest last,
   *  at most `MAX_MADE`. The tree keeps these on screen when they match a hidden pattern. In memory only. */
  made: string[]
  undoLabel: string | null
  redoLabel: string | null
  busy: boolean
}

export const TOAST_MS = 8000
export const MAX_MADE = 200
const ERROR_TOAST_MS = 14000

const stack = new UndoStack()
let state: FileOpsState = {
  clipboard: null, toast: null, conflict: null, selections: {}, renaming: null, made: [], undoLabel: null, redoLabel: null, busy: false,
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

/** Modification time and size of what an action made, so Undo can tell when it changed since. */
async function stampsOf(record: OpRecord): Promise<Stamps | undefined> {
  const made = madeByAction(record)
  if (!made.length) return undefined
  const stamps: Stamps = {}
  await Promise.all(made.map((p) => api.stat(p).then((m) => void (stamps[p] = { mtime: m.mtime, size: m.size }), () => undefined)))
  return stamps
}

/** Refuses Undo of a create or copy whose result changed after it was made: trashing it would lose that work. */
async function checkUnchanged(stamps: Stamps | undefined) {
  if (!stamps) return
  const now: Record<string, { mtime: number; size: number } | null> = {}
  await Promise.all(Object.keys(stamps).map((p) => api.stat(p).then((m) => void (now[p] = m), () => void (now[p] = null))))
  const changed = changedSince(stamps, now)
  if (changed) throw new Error(`"${nameOf(changed)}" changed after it was created; move it to the Trash yourself if you want it gone.`)
}

/** Saves the notes these actions would move, rename or trash, so their edits go with them. Refuses when one cannot be saved. */
async function saveNotesFirst(actions: FileAction[]) {
  const app = getApp()
  const notes = [...new Set([...app.dirtyNotes, ...(app.editPath ? [app.editPath] : [])])]
  const touched = [...new Set(actions.flatMap((a) => notesTouched(a, notes)))]
  const left = touched.length ? await flushNotes(touched) : []
  if (left.length) throw new Error(`"${nameOf(left[0])}" has edits that could not be saved; save or copy them first, then try again.`)
}

/** A move, copy or trash of a folder and something inside it acts on the folder alone. */
function withTopLevel(a: FileAction): FileAction {
  if (a.op === 'move' || a.op === 'copy') return { ...a, sources: topLevel(a.sources) }
  if (a.op === 'trash') return { ...a, paths: topLevel(a.paths) }
  return a
}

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

/** Records paths the owner just made, so the tree shows them even when they match a hidden pattern. */
export function noteMade(paths: string[]) {
  if (!paths.length) return
  const made = [...state.made.filter((p) => !paths.includes(p)), ...paths]
  set({ made: made.slice(-MAX_MADE) })
}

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
  if (record.kind !== 'trash') noteMade(results)
  if (pane && record.kind !== 'trash' && results.length) {
    results.forEach((p) => expand(parentOf(p)))
    setSelection(pane, { paths: results, anchor: results[0] })
  }
}

/** Runs `action` in `root`, records it for Undo and shows what happened. `pane` gets the results selected.
 *  A failure shows the backend's text in the toast, unless `quiet` (the caller shows it inline), and rejects. */
export async function perform(root: string, action: FileAction, pane: string | null = null, quiet = false): Promise<OpRecord> {
  if (state.busy) {
    const busy = new Error('Another file operation is still running; try again when it finishes.')
    if (!quiet) showToast(busy.message, 'error')
    throw busy
  }
  action = withTopLevel(action)
  set({ busy: true })
  try {
    if (action.op === 'trash') {
      // A row whose file was removed outside Margin (Finder, a shell) is dropped instead of failing.
      const paths = action.paths
      const present = await Promise.all(paths.map((p) => api.stat(p).then(() => true, () => false)))
      const gone = paths.filter((_, i) => !present[i])
      if (gone.length) {
        onFsChanged(gone)
        void pruneMissingTabs()
        action = { ...action, paths: paths.filter((_, i) => present[i]) }
        if (!action.paths.length) return { kind: 'trash', items: [] }
      }
    }
    await saveNotesFirst([action])
    const record = await run(action, root)
    const done = record.items.filter((i) => i.to !== null).length
    if (done === 0) {
      showToast(allSkipped(record.items.length), 'done')
      return record
    }
    stack.push(action, record, root, await stampsOf(record))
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

/** Asks the conflict dialog about one item; `hiddenNames` are the lowercased names in `destDir` flagged hidden. */
const ask = (destDir: string, hiddenNames: ReadonlySet<string> = new Set()) => (source: string, remaining: number) =>
  new Promise<AskResult>((resolve) =>
    set({
      conflict: {
        source, destDir, remaining, existingHidden: hiddenNames.has(nameOf(source).toLowerCase()),
        answer: (r) => { set({ conflict: null }); resolve(r) },
      },
    }),
  )

/** Moves or copies `sources` into `destDir`, asking about each name that is taken there. */
export async function transfer(root: string, op: 'move' | 'copy', sources: string[], destDir: string, pane: string | null) {
  sources = topLevel(sources)
  let existing: string[] = []
  const hiddenNames = new Set<string>()
  try {
    const entries = await api.listDir(destDir, false)
    existing = entries.map((e) => e.name)
    entries.forEach((e) => e.hidden && hiddenNames.add(e.name.toLowerCase()))
  } catch {
    // the backend reports a missing folder when the operation runs
  }
  const answers = await resolveConflicts(findConflicts(sources, destDir, existing), ask(destDir, hiddenNames))
  if (!answers) return null
  const action = transferAction(op, sources, destDir, answers)
  if (!action) {
    showToast(allSkipped(sources.length), 'done')
    return null
  }
  return perform(root, action, pane).catch(() => null)
}

export function setClipboard(mode: Clipboard['mode'], paths: string[]) {
  if (paths.length) set({ clipboard: { mode, paths: topLevel(paths) } })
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
      await checkUnchanged(entry.stamps)
      await saveNotesFirst(inverse(entry.record))
      await stack.undo(askingRun)
      // Settle on the record of what undo did: the reverse moves, put-backs and trashings.
      onFsChanged(touched(entry.record))
      const back = entry.record.items
        .filter((i) => i.from && i.to && (entry.record.kind === 'move' || entry.record.kind === 'rename'))
        .map((i): [string, string] => [i.to!, i.from!])
      followMoves(back)
      void pruneMissingTabs()
      showToast(`Undid: ${label}`, 'undone', 'redo')
    } else {
      await saveNotesFirst([entry.action])
      await stack.redo(run, stampsOf)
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

/** Runs an undo step; a put-back whose spot is taken asks Replace, Keep both or Skip instead of failing. */
const askingRun: RunAction = async (a, root) => {
  try {
    return await run(a, root)
  } catch (e) {
    if (a.op !== 'restore' || a.conflict || !String(e).includes('DESTINATION_EXISTS')) throw e
    const r = await ask(parentOf(a.original))(a.original, 0)
    if (r.answer === 'cancel') throw e
    return run({ ...a, conflict: r.answer }, root)
  }
}

export const undo = () => step('undo')
export const redo = () => step('redo')
