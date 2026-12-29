import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { typeLabel } from '../lib/fileKind'
import { recordOwnSave } from '../lib/lastLook'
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

/** New text in a textarea moves the caret to its end, which can scroll it. */
export function restorePlace(el: Pick<HTMLTextAreaElement, 'scrollTop' | 'setSelectionRange'>, at: { top: number; start: number; end: number }) {
  el.setSelectionRange(at.start, at.end)
  el.scrollTop = at.top
}

export function NoteEditor({ root, path, rev }: { root: string; path: string; rev: number }) {
  const [text, setText] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>('saved')
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)
  const saver = useRef<NoteSaver | null>(null)
  const untrack = useRef<(() => void) | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  /** Where the text was scrolled and the caret stood before a reload, put back once the new text is in. */
  const place = useRef<{ top: number; start: number; end: number } | null>(null)
  useLayoutEffect(() => {
    if (area.current && place.current) restorePlace(area.current, place.current)
    place.current = null
  }, [text])

  const onStatus = (s: Status, err: string | null) => {
    setStatus(s)
    setError(err)
    setNoteDirty(path, saver.current?.dirty ?? false)
  }

  /** Reads the note from disk. Keeps the user's text if they typed while it was being read. */
  const load = async (discardEdits = false) => {
    const before = saver.current?.version
    try {
      // The time first: a write between the two then shows as a change, never as text we already have.
      const meta = await api.stat(path)
      const file = await api.readText(path, MAX_NOTE)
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
      let onDisk = file.content
      const write = async (c: string, m: number | null, f: boolean) => {
        const mtime = await api.saveNote(root, path, c, m, f)
        recordOwnSave(path, onDisk, c)
        onDisk = c
        return mtime
      }
      const s = new NoteSaver(write, onStatus, draft ?? fresh, !!draft)
      saver.current = s
      untrack.current?.()
      untrack.current = trackSaver(path, s)
      const el = area.current
      if (el && el.value !== s.text) place.current = { top: el.scrollTop, start: el.selectionStart, end: el.selectionEnd }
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
    const s = saver.current
    if (!s) return
    s.changedOnDisk(async () => (await api.stat(path)).mtime).then((changed) => {
      if (!changed || saver.current !== s) return
      if (s.dirty) setStatus('conflict')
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
          ref={area}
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
          <MarkdownView text={text} path={path} root={root} className="markdown note-preview" />
        )}
      </div>
    </div>
  )
}
