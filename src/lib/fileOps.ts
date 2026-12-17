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
  /** A note unless `anyType` (the New file item, with "any file type" on in Settings). */
  | { op: 'createFile'; parent: string; name: string; anyType?: boolean }
  | { op: 'trash'; paths: string[] }
  /** Without `conflict` a taken spot fails with `DESTINATION_EXISTS`, so the UI can ask. */
  | { op: 'restore'; trashed: string; original: string; conflict?: Conflict }
  | { op: 'moveExact'; from: string; to: string }
  /** Undo of a copy, a create or a put-back: trashes what that action made. Gated by the master switch only. */
  | { op: 'trashForUndo'; paths: string[] }
  /** One owner action made of several backend calls (a move whose items got different conflict answers). */
  | { op: 'batch'; actions: FileAction[] }

/** Runs `action` in the open folder `root`. */
export type RunAction = (action: FileAction, root: string) => Promise<OpRecord>

const message = (e: unknown) => String(e).replace(/^Error: /, '')

/** Runs each action in turn and returns one record holding every item. When a step fails, the steps
 *  before it are undone, so the batch is all or nothing, and the error is rethrown; when putting an
 *  earlier step back fails too, the error says what was left. */
export async function runBatch(run: (a: FileAction) => Promise<OpRecord>, actions: FileAction[]): Promise<OpRecord> {
  const done: OpRecord[] = []
  for (const a of actions) {
    try {
      done.push(await run(a))
    } catch (e) {
      const failures: string[] = []
      for (const r of done.reverse()) {
        for (const step of inverse(r)) await run(step).catch((err: unknown) => void failures.push(message(err)))
      }
      if (failures.length) throw new Error(`${message(e)} Putting the earlier items back also failed: ${failures.join('; ')}`)
      throw e
    }
  }
  return { kind: done[0]?.kind ?? 'move', items: done.flatMap((r) => r.items) }
}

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

/** A created or copied item's modification time and size right after the action, by path. */
export type Stamps = Record<string, { mtime: number; size: number }>

export interface UndoEntry {
  action: FileAction
  record: OpRecord
  root: string
  /** Set for actions whose undo trashes what they made (see `madeByAction`). */
  stamps?: Stamps
}

/** The paths an action made, which its undo moves to the Trash: copies, new items and put-backs. */
export function madeByAction(record: OpRecord): string[] {
  const makes = record.kind === 'copy' || record.kind === 'create_folder' || record.kind === 'create_file' || record.kind === 'restore'
  return makes ? record.items.map((i) => i.to).filter((p): p is string => p !== null) : []
}

/** The first path whose modification time or size moved since `before`, or null. A path that is gone is not a change. */
export function changedSince(before: Stamps, now: Record<string, { mtime: number; size: number } | null>): string | null {
  for (const [p, b] of Object.entries(before)) {
    const n = now[p]
    if (n && (Math.abs(n.mtime - b.mtime) > 0.001 || n.size !== b.size)) return p
  }
  return null
}

/** The notes in `notes` an action moves, renames or trashes (directly or inside a moved folder). */
export function notesTouched(action: FileAction, notes: readonly string[]): string[] {
  const sources = (a: FileAction): string[] => {
    switch (a.op) {
      case 'move':
      case 'trash':
      case 'trashForUndo':
        return a.op === 'move' ? a.sources : a.paths
      case 'rename': return [a.path]
      case 'moveExact': return [a.from]
      case 'batch': return a.actions.flatMap(sources)
      default: return []
    }
  }
  const from = sources(action)
  return notes.filter((n) => from.some((s) => n === s || n.startsWith(`${s}/`)))
}

/** Everything done in Margin this session. Undo runs the inverse steps all or nothing (as `runBatch`), so
 *  a failed undo leaves the files as they were and keeps its entry to try again; the error is rethrown. */
export class UndoStack {
  private done: UndoEntry[] = []
  private undone: UndoEntry[] = []

  constructor(private readonly cap = UNDO_CAP) {}

  push(action: FileAction, record: OpRecord, root = '', stamps?: Stamps) {
    this.done.push({ action, record, root, stamps })
    if (this.done.length > this.cap) this.done.shift()
    this.undone = []
  }

  get canUndo() {
    return this.done.length > 0
  }

  get canRedo() {
    return this.undone.length > 0
  }

  /** The entry Undo would reverse. */
  get nextUndo(): UndoEntry | undefined {
    return this.done[this.done.length - 1]
  }

  /** The entry Redo would run again. */
  get nextRedo(): UndoEntry | undefined {
    return this.undone[this.undone.length - 1]
  }

  clear() {
    this.done = []
    this.undone = []
  }

  /** Runs the inverse of the latest action. False when there is nothing to undo. */
  async undo(run: RunAction): Promise<boolean> {
    const entry = this.nextUndo
    if (!entry) return false
    await runBatch((a) => run(a, entry.root), inverse(entry.record))
    this.done.pop()
    this.undone.push(entry)
    return true
  }

  /** Runs the latest undone action again and keeps the new record (and `stamps`). False when there is nothing to redo. */
  async redo(run: RunAction, stamps?: (record: OpRecord) => Promise<Stamps | undefined>): Promise<boolean> {
    const entry = this.nextRedo
    if (!entry) return false
    const record = await run(entry.action, entry.root)
    this.undone.pop()
    this.done.push({ action: entry.action, record, root: entry.root, stamps: await stamps?.(record) })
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
