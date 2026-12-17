/** File-tree operations as data: the records the backend returns, the actions that produce them, the
 *  session undo/redo history, the cut/copy clipboard and multi-select helpers. No I/O here; actions run
 *  through `runFileAction` in `api.ts`. */

export type Conflict = 'skip' | 'keep_both' | 'replace'
export type OpKind = 'move' | 'copy' | 'rename' | 'create_folder' | 'create_file' | 'trash' | 'restore'
export type Outcome = 'done' | 'skipped' | 'kept_both' | 'replaced'

/** An item that was in the way and went to the Trash. */
export interface Replaced {
  original: string
  trashed: string
}

/** Mirrors `file_ops::ItemRecord`. `from` is null for a created item, `to` is null for a skipped one.
 *  For a trashed item `to` is its place in the Trash; for a restored item `from` is. */
export interface ItemRecord {
  from: string | null
  to: string | null
  outcome: Outcome
  replaced: Replaced | null
}

export interface OpRecord {
  kind: OpKind
  items: ItemRecord[]
}

export type FileAction =
  | { op: 'move'; sources: string[]; destDir: string; conflict: Conflict }
  | { op: 'copy'; sources: string[]; destDir: string; conflict: Conflict }
  | { op: 'duplicate'; path: string }
  | { op: 'rename'; path: string; newName: string }
  | { op: 'createFolder'; parent: string; name: string }
  | { op: 'createFile'; parent: string; name: string }
  | { op: 'trash'; paths: string[] }
  | { op: 'restore'; trashed: string; original: string }
  | { op: 'moveExact'; from: string; to: string }
  /** Undo of a copy, a create or a put-back: trashes what that action made. Gated by the master switch only. */
  | { op: 'trashForUndo'; paths: string[] }

export type RunAction = (action: FileAction) => Promise<OpRecord>

/** The actions that undo `record`, in the order to run them. They are `moveExact`, `restore` and
 *  `trashForUndo`, which need only the master switch, so Undo works with any feature switch off. */
export function inverse(record: OpRecord): FileAction[] {
  const steps: FileAction[] = []
  const items = [...record.items].reverse().filter((i) => i.to !== null)
  const restoreReplaced = (i: ItemRecord) => {
    if (i.replaced) steps.push({ op: 'restore', trashed: i.replaced.trashed, original: i.replaced.original })
  }
  switch (record.kind) {
    case 'move':
    case 'rename':
      for (const i of items) {
        if (i.from) steps.push({ op: 'moveExact', from: i.to!, to: i.from })
        restoreReplaced(i)
      }
      break
    case 'copy':
    case 'create_folder':
    case 'create_file':
    case 'restore':
      if (items.length) steps.push({ op: 'trashForUndo', paths: items.map((i) => i.to!) })
      items.forEach(restoreReplaced)
      break
    case 'trash':
      for (const i of items) if (i.from) steps.push({ op: 'restore', trashed: i.to!, original: i.from })
      break
  }
  return steps
}

export const UNDO_CAP = 100

interface Entry {
  action: FileAction
  record: OpRecord
}

/** Everything done in Margin this session. A step that fails drops its entry, because the files no
 *  longer match the record, and the error is rethrown for the UI to show. */
export class UndoStack {
  private done: Entry[] = []
  private undone: Entry[] = []

  constructor(private readonly cap = UNDO_CAP) {}

  push(action: FileAction, record: OpRecord) {
    this.done.push({ action, record })
    if (this.done.length > this.cap) this.done.shift()
    this.undone = []
  }

  get canUndo() {
    return this.done.length > 0
  }

  get canRedo() {
    return this.undone.length > 0
  }

  clear() {
    this.done = []
    this.undone = []
  }

  /** Runs the inverse of the latest action. False when there is nothing to undo. */
  async undo(run: RunAction): Promise<boolean> {
    const entry = this.done.pop()
    if (!entry) return false
    for (const step of inverse(entry.record)) await run(step)
    this.undone.push(entry)
    return true
  }

  /** Runs the latest undone action again and keeps the new record. False when there is nothing to redo. */
  async redo(run: RunAction): Promise<boolean> {
    const entry = this.undone.pop()
    if (!entry) return false
    const record = await run(entry.action)
    this.done.push({ action: entry.action, record })
    return true
  }
}

export interface Clipboard {
  mode: 'cut' | 'copy'
  paths: string[]
}

/** The action a paste into `destDir` runs, and the clipboard after it: a cut is used up, a copy stays. */
export function paste(
  clip: Clipboard | null,
  destDir: string,
  conflict: Conflict,
): { action: FileAction; next: Clipboard | null } | null {
  if (!clip || clip.paths.length === 0) return null
  const op = clip.mode === 'cut' ? 'move' : 'copy'
  return { action: { op, sources: [...clip.paths], destDir, conflict }, next: clip.mode === 'cut' ? null : clip }
}

/** Cmd-click: adds or removes one path. */
export function toggleSelected(selected: string[], path: string): string[] {
  return selected.includes(path) ? selected.filter((p) => p !== path) : [...selected, path]
}

/** Shift-click: every visible row from the anchor to `target`, in tree order. */
export function rangeSelected(visible: string[], anchor: string | null, target: string): string[] {
  const end = visible.indexOf(target)
  const start = anchor === null ? -1 : visible.indexOf(anchor)
  if (end < 0) return []
  if (start < 0) return [target]
  const [lo, hi] = start <= end ? [start, end] : [end, start]
  return visible.slice(lo, hi + 1)
}
