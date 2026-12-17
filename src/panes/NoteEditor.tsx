import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { typeLabel } from '../lib/fileKind'
import { setNoteDirty } from '../lib/store'
import { MarkdownView } from './MarkdownView'
import {
  fromDisk, keepDraft, NoteSaver, takeDraft, trackSaver, usesCrlf, type NoteStatus as Status,
} from '../lib/noteSaver'

const MAX_NOTE = 5 * 1024 * 1024
const AUTOSAVE_MS = 1200

const LABEL: Record<Status, string> = {
  saved: 'Saved',
  unsaved: 'Unsaved changes',
  saving: 'Saving…',
  conflict: 'Changed on disk',
  error: 'Not saved',
}

export function NoteEditor({ root, path, rev }: { root: string; path: string; rev: number }) {
  const [text, setText] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>('saved')
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)
  const saver = useRef<NoteSaver | null>(null)
  const untrack = useRef<(() => void) | null>(null)

  const onStatus = (s: Status, err: string | null) => {
    setStatus(s)
    setError(err)
    setNoteDirty(path, saver.current?.dirty ?? false)
  }

  /** Reads the note from disk. Keeps the user's text if they typed while it was being read. */
  const load = async (discardEdits = false) => {
    const before = saver.current?.version
    try {
      const [file, meta] = await Promise.all([api.readText(path, MAX_NOTE), api.stat(path)])
      if (file.truncated || file.binary) throw new Error('This file is too large or not text, so it opens read-only.')
      if (file.lossy) throw new Error('This file is not UTF-8 text, so it opens read-only.')
      if (!discardEdits && saver.current) {
        if (before === undefined) return // another load already set this note up
        if (saver.current.version !== before) {
          setStatus('conflict')
          return
        }
      }
      const draft = takeDraft(path)
      const fresh = { text: fromDisk(file.content), mtime: meta.mtime, crlf: usesCrlf(file.content) }
      const s = new NoteSaver((c, m, f) => api.saveNote(root, path, c, m, f), onStatus, draft ?? fresh, !!draft)
      saver.current = s
      untrack.current?.()
      untrack.current = trackSaver(path, s)
      setText(s.text)
      onStatus(draft ? 'unsaved' : 'saved', null)
    } catch (e) {
      onStatus('error', String(e))
    }
  }

  useEffect(() => {
    void load()
    // Closing the editor (Done, another file, a bridge request) saves what is left first. A save the
    // disk refuses keeps the text as a draft for the next time this note opens.
    return () => {
      const s = saver.current
      untrack.current?.()
      untrack.current = null
      if (s?.dirty) void s.flush().then((ok) => ok || keepDraft(path, s.draft()))
    }
  }, [path]) // eslint-disable-line react-hooks/exhaustive-deps

  // A change on disk we did not make: reload if there is nothing to lose, otherwise flag the conflict.
  useEffect(() => {
    if (text === null || rev === 0) return
    api.stat(path).then((meta) => {
      const s = saver.current
      if (s && s.mtime !== null && Math.abs(meta.mtime - s.mtime) < 0.001) return
      if (s?.dirty) setStatus('conflict')
      else void load()
    }).catch(() => undefined)
  }, [rev]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (status !== 'unsaved') return
    const id = setTimeout(() => void saver.current?.save(), AUTOSAVE_MS)
    return () => clearTimeout(id)
  }, [text, status])

  if (text === null) return <div className="empty">{error ?? 'Loading…'}</div>
  const isMarkdown = typeLabel(path) !== 'txt'

  return (
    <div className="note-editor">
      <div className="note-bar">
        <span className={`note-status ${status}`}>{LABEL[status]}</span>
        {isMarkdown && (
          <label>
            <input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} />
            preview
          </label>
        )}
        <button disabled={status === 'saved' || status === 'saving'} onClick={() => void saver.current?.save()}>
          Save
        </button>
      </div>
      {status === 'conflict' && (
        <div className="note-conflict">
          This note changed on disk while you were editing.
          <button onClick={() => void load(true)}>Reload from disk</button>
          <button onClick={() => void saver.current?.save(true)}>Overwrite with mine</button>
        </div>
      )}
      {status === 'error' && error && <div className="note-conflict">{error}</div>}
      <div className={`note-panes${isMarkdown && preview ? ' split' : ''}`}>
        <textarea
          autoFocus
          spellCheck
          value={text}
          onChange={(e) => {
            saver.current?.edit(e.target.value)
            setText(e.target.value)
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
              e.preventDefault()
              void saver.current?.save()
            }
          }}
        />
        {isMarkdown && preview && (
          <div className="markdown note-preview">
            <MarkdownView text={text} />
          </div>
        )}
      </div>
    </div>
  )
}
