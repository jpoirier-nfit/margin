import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type ContentHit, type NameHit } from './lib/api'
import {
  ancestorDirs, CONTENT_LIMIT, limitNote, moveIndex, NAME_LIMIT, parentOf, splitByByteRange,
  type SearchMode, wantsContents, wantsNames,
} from './lib/search'
import { clearSearchIntent, expand, openFile, setJumpTo, useApp } from './lib/store'

const MODES: [SearchMode, string][] = [['names', 'Names'], ['contents', 'Contents'], ['both', 'Both']]

type Row = { kind: 'name'; hit: NameHit } | { kind: 'content'; hit: ContentHit }

const errorText = (e: unknown) => String(e).replace(/^Error: /, '')

function Snippet({ hit }: { hit: ContentHit }) {
  const [before, match, after] = splitByByteRange(hit.snippet, hit.col_start, hit.col_end)
  return (
    <span className="search-snippet">
      {before}<mark>{match}</mark>{after}
    </span>
  )
}

export function SearchBox() {
  const app = useApp()
  const root = app.root
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<SearchMode>('both')
  const [regex, setRegex] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [names, setNames] = useState<NameHit[]>([])
  const [contents, setContents] = useState<ContentHit[]>([])
  const [nameError, setNameError] = useState<string | null>(null)
  const [contentError, setContentError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const requestId = useRef(0)

  useEffect(() => {
    const intent = app.searchIntent
    if (!intent) return
    clearSearchIntent()
    if (intent.mode) setMode(intent.mode)
    if (intent.query !== undefined) setQuery(intent.query)
    setOpen(true)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.select()
    })
  }, [app.searchIntent])

  useEffect(() => {
    const id = ++requestId.current
    const q = query.trim()
    if (!root || !q) {
      setNames([])
      setContents([])
      setNameError(null)
      setContentError(null)
      setBusy(false)
      return
    }
    setBusy(true)
    const timer = setTimeout(() => {
      const jobs: Promise<unknown>[] = []
      const current = () => id === requestId.current
      if (wantsNames(mode)) {
        jobs.push(
          api.searchNames(root, q, NAME_LIMIT, app.respectIgnore).then(
            (r) => current() && (setNames(r), setNameError(null)),
            (e) => current() && (setNames([]), setNameError(errorText(e))),
          ),
        )
      } else setNames([])
      if (wantsContents(mode)) {
        jobs.push(
          api.searchContents(root, query, regex, caseSensitive, CONTENT_LIMIT, app.respectIgnore).then(
            (r) => current() && (setContents(r), setContentError(null)),
            (e) => current() && (setContents([]), setContentError(errorText(e))),
          ),
        )
      } else setContents([])
      void Promise.all(jobs).then(() => current() && (setBusy(false), setActive(0)))
    }, 200)
    return () => clearTimeout(timer)
  }, [root, query, mode, regex, caseSensitive, app.respectIgnore])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => wrap.current?.contains(e.target as Node) || setOpen(false)
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const rows = useMemo<Row[]>(
    () => [
      ...names.map((hit): Row => ({ kind: 'name', hit })),
      ...contents.map((hit): Row => ({ kind: 'content', hit })),
    ],
    [names, contents],
  )

  useEffect(() => {
    body.current?.querySelector('.search-row.active')?.scrollIntoView({ block: 'nearest' })
  }, [active, rows])

  const openRow = (row: Row) => {
    if (!root) return
    if (row.kind === 'name' && row.hit.is_dir) {
      ancestorDirs(root, row.hit.path, true).forEach(expand)
      return
    }
    ancestorDirs(root, row.hit.path, false).forEach(expand)
    openFile(row.hit.path, true)
    if (row.kind === 'content') setJumpTo({ path: row.hit.path, line: row.hit.line })
    setOpen(false)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setOpen(false)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      setActive((i) => moveIndex(i, e.key === 'ArrowDown' ? 1 : -1, rows.length))
    } else if (e.key === 'Enter' && rows[active]) {
      e.preventDefault()
      openRow(rows[active])
    }
  }

  const nameNote = limitNote(names.length, NAME_LIMIT)
  const contentNote = limitNote(contents.length, CONTENT_LIMIT)
  const hasQuery = query.trim() !== ''
  const noResults = hasQuery && !busy && rows.length === 0 && !nameError && !contentError

  const group = (title: string, count: number, note: string | null) => (
    <div className="search-group">
      <span>{title}</span>
      <span className="dim">{count}{note ? `, ${note}` : ''}</span>
    </div>
  )

  return (
    <div className="search" ref={wrap} onKeyDown={onKeyDown}>
      <input
        ref={input}
        className="search-input"
        value={query}
        onChange={(e) => (setQuery(e.target.value), setOpen(true))}
        onFocus={() => setOpen(true)}
        placeholder={root ? 'Search files and contents (Cmd-K)' : 'Set a root folder first'}
        spellCheck={false}
        disabled={!root}
      />
      {open && root && (
        <div className="search-drop">
          <div className="search-controls">
            <div className="seg" role="group" aria-label="Search scope">
              {MODES.map(([m, label]) => (
                <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{label}</button>
              ))}
            </div>
            <button
              className={regex ? 'on' : ''}
              disabled={!wantsContents(mode)}
              onClick={() => setRegex(!regex)}
              title="Treat the query as a regular expression (contents)"
            >
              .*
            </button>
            <button
              className={caseSensitive ? 'on' : ''}
              disabled={!wantsContents(mode)}
              onClick={() => setCaseSensitive(!caseSensitive)}
              title="Match case (contents)"
            >
              Aa
            </button>
          </div>
          <div className="search-body" ref={body}>
            {root && !hasQuery && <div className="empty">Type to search file names and contents under the root.</div>}
            {noResults && <div className="empty">No matches for "{query.trim()}".</div>}
            {wantsNames(mode) && hasQuery && (nameError || names.length > 0) && (
              <>
                {group('Files and folders', names.length, nameNote)}
                {nameError && <div className="search-error">{nameError}</div>}
                {names.map((hit, i) => (
                  <div
                    key={hit.path}
                    className={`search-row${active === i ? ' active' : ''}`}
                    onClick={() => (setActive(i), openRow(rows[i]))}
                  >
                    <span className="search-icon">{hit.is_dir ? '/' : ''}</span>
                    <span className="search-name">{hit.name}</span>
                    <span className="search-path dim ellipsis">{parentOf(hit.rel_path)}</span>
                  </div>
                ))}
              </>
            )}
            {wantsContents(mode) && hasQuery && (contentError || contents.length > 0) && (
              <>
                {group('In files', contents.length, contentNote)}
                {contentError && <div className="search-error">{contentError}</div>}
                {contents.map((hit, j) => {
                  const i = names.length + j
                  return (
                    <div
                      key={`${hit.path}:${hit.line}`}
                      className={`search-row content${active === i ? ' active' : ''}`}
                      onClick={() => (setActive(i), openRow(rows[i]))}
                    >
                      <span className="search-loc ellipsis">
                        {hit.rel_path}<span className="dim">:{hit.line}</span>
                      </span>
                      <Snippet hit={hit} />
                    </div>
                  )
                })}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
