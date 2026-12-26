export type NoteStatus = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error'

/** Writes `content` and resolves to the new mtime; rejects with `CHANGED_ON_DISK` on a conflict. */
export type WriteNote = (content: string, expectedMtime: number | null, force: boolean) => Promise<number>

export interface NoteDraft {
  text: string
  mtime: number | null
  crlf: boolean
}

/** True when every line break is CRLF. A textarea hands back LF, so saves convert back. */
export const usesCrlf = (raw: string) => raw.includes('\r\n') && !/(^|[^\r])\n/.test(raw)
export const fromDisk = (raw: string) => raw.replace(/\r\n/g, '\n')
export const toDisk = (text: string, crlf: boolean) => (crlf ? text.replace(/\n/g, '\r\n') : text)

/**
 * One note's text and its saves. Saves never overlap, text edited while a save is in flight
 * stays unsaved, and `flush` saves whatever is left before the editor closes.
 */
export class NoteSaver {
  text: string
  mtime: number | null
  readonly crlf: boolean
  private edits = 0
  private savedEdits = 0
  private inFlight: Promise<void> | null = null
  /** The last save hit a conflict or an error; retrying needs the user. */
  private stuck = false

  constructor(
    private readonly write: WriteNote,
    private readonly onStatus: (status: NoteStatus, error: string | null) => void,
    draft: NoteDraft,
    unsaved = false,
  ) {
    this.text = draft.text
    this.mtime = draft.mtime
    this.crlf = draft.crlf
    if (unsaved) this.edits = 1
  }

  get dirty() {
    return this.edits !== this.savedEdits
  }

  /** Increases with every edit; compare two readings to see whether the user typed in between. */
  get version() {
    return this.edits
  }

  edit(text: string) {
    this.text = text
    this.edits++
    this.stuck = false
    this.onStatus('unsaved', null)
  }

  save(force = false): Promise<void> {
    if (this.inFlight) {
      return this.inFlight.then(() => (this.dirty && (force || !this.stuck) ? this.save(force) : undefined))
    }
    if (!this.dirty) return Promise.resolve()
    const edits = this.edits
    this.onStatus('saving', null)
    this.inFlight = this.write(toDisk(this.text, this.crlf), this.mtime, force)
      .then(
        (mtime) => {
          this.mtime = mtime
          this.savedEdits = edits
          this.stuck = false
          this.onStatus(this.dirty ? 'unsaved' : 'saved', null)
        },
        (e) => {
          const msg = String(e)
          this.stuck = true
          if (msg === 'CHANGED_ON_DISK') this.onStatus('conflict', null)
          else this.onStatus('error', msg)
        },
      )
      .finally(() => {
        this.inFlight = null
      })
    return this.inFlight
  }

  /** Whether the file on disk is not the one last read or saved here. `mtimeNow` reads its time. A save of our own that
   *  runs meanwhile is waited for, so it never counts as someone else's change. */
  async changedOnDisk(mtimeNow: () => Promise<number>): Promise<boolean> {
    for (;;) {
      if (this.inFlight) await this.inFlight
      const known = this.mtime
      const now = await mtimeNow()
      if (this.inFlight || this.mtime !== known) continue
      return known === null || Math.abs(now - known) >= 0.001
    }
  }

  /** Saves until nothing is left or a save needs the user. Resolves to whether everything was saved. */
  async flush(): Promise<boolean> {
    while (this.dirty && !this.stuck) await this.save()
    if (this.inFlight) await this.inFlight
    return !this.dirty
  }

  draft(): NoteDraft {
    return { text: this.text, mtime: this.mtime, crlf: this.crlf }
  }
}

/** The saver of each note open in an editor, so a file operation can save a note before moving it. */
const open = new Map<string, NoteSaver>()

/** Records `saver` as the open editor of `path`; the returned function forgets it again. */
export function trackSaver(path: string, saver: NoteSaver): () => void {
  open.set(path, saver)
  return () => void (open.get(path) === saver && open.delete(path))
}

/** Saves the open notes among `paths` and resolves to the ones whose edits could not be saved. */
export async function flushNotes(paths: readonly string[]): Promise<string[]> {
  const left: string[] = []
  for (const p of paths) {
    const s = open.get(p)
    if (s && !(await s.flush())) left.push(p)
  }
  return left
}

/** Notes with edits that are not on disk: open editors with unsaved text and drafts of closed notes. */
export const unsavedNotes = (): string[] => [
  ...[...open].filter(([, s]) => s.dirty).map(([p]) => p),
  ...[...drafts.keys()].filter((p) => !open.has(p)),
]

/** Text of notes closed while a save was refused, keyed by path, restored when the note reopens. */
const drafts = new Map<string, NoteDraft>()

/** Keeps drafts with their notes after a move or rename: `at` gives each path's new place. */
export function remapDrafts(at: (p: string) => string) {
  const entries = [...drafts]
  drafts.clear()
  for (const [p, d] of entries) drafts.set(at(p), d)
}
export const keepDraft = (path: string, draft: NoteDraft) => void drafts.set(path, draft)
export function takeDraft(path: string): NoteDraft | undefined {
  const d = drafts.get(path)
  drafts.delete(path)
  return d
}
