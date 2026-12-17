import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api } from '../lib/api'
import { typeLabel } from '../lib/fileKind'

type Status = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error'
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
  const mtime = useRef<number | null>(null)
  const dirty = useRef(false)

  const load = async () => {
    try {
      const [file, meta] = await Promise.all([api.readText(path, MAX_NOTE), api.stat(path)])
      if (file.truncated || file.binary) throw new Error('This file is too large or not text, so it opens read-only.')
      if (file.lossy) throw new Error('This file is not UTF-8 text, so it opens read-only.')
      mtime.current = meta.mtime
      dirty.current = false
      setText(file.content)
      setStatus('saved')
      setError(null)
    } catch (e) {
      setError(String(e))
      setStatus('error')
    }
  }

  useEffect(() => {
    void load()
  }, [path]) // eslint-disable-line react-hooks/exhaustive-deps

  // A change on disk we did not make: reload if there is nothing to lose, otherwise flag the conflict.
  useEffect(() => {
    if (text === null || rev === 0) return
    api.stat(path).then((meta) => {
      if (mtime.current !== null && Math.abs(meta.mtime - mtime.current) < 0.001) return
      if (dirty.current) setStatus('conflict')
      else void load()
    }).catch(() => undefined)
  }, [rev]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (content: string, force = false) => {
    setStatus('saving')
    try {
      mtime.current = await api.saveNote(root, path, content, mtime.current, force)
      dirty.current = false
      setStatus('saved')
      setError(null)
    } catch (e) {
      if (String(e) === 'CHANGED_ON_DISK') setStatus('conflict')
      else {
        setStatus('error')
        setError(String(e))
      }
    }
  }

  const textRef = useRef(text)
  textRef.current = text
  useEffect(() => {
    if (status !== 'unsaved') return
    const id = setTimeout(() => textRef.current !== null && void save(textRef.current), AUTOSAVE_MS)
    return () => clearTimeout(id)
  }, [text, status]) // eslint-disable-line react-hooks/exhaustive-deps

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
        <button disabled={status === 'saved' || status === 'saving'} onClick={() => void save(text)}>
          Save
        </button>
      </div>
      {status === 'conflict' && (
        <div className="note-conflict">
          This note changed on disk while you were editing.
          <button onClick={() => void load()}>Reload from disk</button>
          <button onClick={() => void save(text, true)}>Overwrite with mine</button>
        </div>
      )}
      {status === 'error' && error && <div className="note-conflict">{error}</div>}
      <div className={`note-panes${isMarkdown && preview ? ' split' : ''}`}>
        <textarea
          autoFocus
          spellCheck
          value={text}
          onChange={(e) => {
            dirty.current = true
            setText(e.target.value)
            setStatus('unsaved')
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
              e.preventDefault()
              void save(text)
            }
          }}
        />
        {isMarkdown && preview && (
          <div className="markdown note-preview">
            <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
          </div>
        )}
      </div>
    </div>
  )
}
