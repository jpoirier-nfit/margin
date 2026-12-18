import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, type ChangedFile } from '../lib/api'
import { refLabel } from '../lib/compare'
import { parseUnifiedDiff, toSideBySide, type DiffLine, type Hunk } from '../lib/diff'
import {
  reviewedFor, selectionFor, setSideBySide, setViewMode, useGit, type AiDiff,
} from '../lib/gitStore'
import { isTextEntry } from '../lib/keys'
import { useApp } from '../lib/store'

const MARK = { ctx: ' ', add: '+', del: '\u2212' } as const

function Cell({ line, side }: { line: DiffLine | null; side: 'old' | 'new' }) {
  if (!line) return <><span className="dno" /><span className="dtext empty-cell" /></>
  const no = side === 'old' ? line.oldNo : line.newNo
  return (
    <>
      <span className="dno">{no}</span>
      <span className={`dtext k-${line.kind}`}><span className="dmark">{MARK[line.kind]}</span>{line.text}</span>
    </>
  )
}

function HunkView({ hunk, split, hunkRef }: { hunk: Hunk; split: boolean; hunkRef: (el: HTMLDivElement | null) => void }) {
  const rows = useMemo(() => (split ? toSideBySide(hunk) : []), [hunk, split])
  return (
    <div className="hunk" ref={hunkRef}>
      <div className="hunk-head">{hunk.header}</div>
      {split ? (
        <div className="dgrid split">
          {rows.map((r, i) => (
            <div className="drow" key={i}>
              <Cell line={r.left} side="old" />
              <Cell line={r.right} side="new" />
            </div>
          ))}
        </div>
      ) : (
        <div className="dgrid inline">
          {hunk.lines.map((l, i) => (
            <div className="drow" key={i}>
              <span className="dno">{l.oldNo}</span>
              <span className="dno">{l.newNo}</span>
              <span className={`dtext k-${l.kind}`}><span className="dmark">{MARK[l.kind]}</span>{l.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** `ai` is a diff the AI asked for with its own base: it compares that base with the repository's working tree. */
export function DiffView({ path, file, rev, ai }: { path: string; file: ChangedFile; rev: number; ai?: AiDiff | null }) {
  const app = useApp()
  const g = useGit()
  const root = ai ? ai.repo : app.repo
  const [text, setText] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [current, setCurrent] = useState(-1)
  const refs = useRef<(HTMLDivElement | null)[]>([])
  const changes = g.changes
  const baseSha = ai ? ai.base : changes?.base_sha
  const compareSha = ai ? null : (changes?.compare_sha ?? null)

  useEffect(() => {
    if (!root || !baseSha) return
    let live = true
    setErr(null)
    api
      .gitFileDiff(root, baseSha, compareSha, file.path, file.old_path)
      .then((t) => live && (setText(t), setCurrent(-1)))
      .catch((e) => live && setErr(String(e)))
    return () => {
      live = false
    }
  }, [root, baseSha, compareSha, file.path, file.old_path, rev])

  const parsed = useMemo(() => (text === null ? null : parseUnifiedDiff(text)), [text])
  const count = parsed?.hunks.length ?? 0

  const go = (delta: number) => {
    if (!count) return
    const next = Math.min(count - 1, Math.max(0, current + delta))
    setCurrent(next)
    refs.current[next]?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  const goRef = useRef(go)
  goRef.current = go

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTextEntry(e.target)) return
      if (e.key === 'n') goRef.current(1)
      else if (e.key === 'p') goRef.current(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const sel = selectionFor(g, root)
  const reviewedSha = reviewedFor(g, root)
  const baseLabel = ai ? `${ai.base} (asked for by the AI)` : sel ? refLabel(sel.base, reviewedSha) : 'base'
  const compareLabel = ai ? 'your working tree' : sel ? refLabel(sel.compare, reviewedSha) : 'compare'

  let body: ReactNode
  if (err) body = <div className="error-text">{err}</div>
  else if (!parsed) body = <div className="empty">Loading…</div>
  else if (parsed.binary || file.binary) body = <div className="empty">Binary file: there is no text diff to show.</div>
  else if (parsed.hunks.length === 0) body = <div className="empty">No differences in this file.</div>
  else {
    refs.current.length = parsed.hunks.length
    body = parsed.hunks.map((h, i) => (
      <HunkView key={i} hunk={h} split={g.sideBySide} hunkRef={(el) => (refs.current[i] = el)} />
    ))
  }

  return (
    <div className="diffview" data-path={path}>
      <div className="diff-head">
        <span className="diff-labels ellipsis">
          {baseLabel} {'\u2192'} {compareLabel}
        </span>
        {!file.binary && !ai && (
          <span className="counts">
            <span className="plus">+{file.added ?? 0}</span> <span className="minus">{'\u2212'}{file.deleted ?? 0}</span>
          </span>
        )}
        <span className="spacer" />
        <button onClick={() => go(-1)} disabled={!count} title="Previous change (p)">Prev</button>
        <button onClick={() => go(1)} disabled={!count} title="Next change (n)">Next</button>
        <span className="dim">{count ? `${Math.max(current + 1, 0)} of ${count}` : ''}</span>
        <button className={g.sideBySide ? 'on' : ''} onClick={() => setSideBySide(!g.sideBySide)}>
          {g.sideBySide ? 'Side by side' : 'Inline'}
        </button>
      </div>
      <div className="diff-body">{body}</div>
    </div>
  )
}

/** File | Diff tabs around the preview when the file is part of the current comparison. */
export function GitTabs({ path, rev, children }: { path: string; rev: number; children: ReactNode }) {
  const app = useApp()
  const g = useGit()
  const root = app.repo
  const ai = g.aiDiff?.path === path ? g.aiDiff : null
  const file = ai
    ? { path: path.slice(ai.repo.length + 1), old_path: null, status: 'modified' as const, added: null, deleted: null, binary: false }
    : root && g.changes && g.loadedRepo === root
      ? g.changes.files.find((f) => `${root}/${f.path}` === path)
      : undefined
  if (!file) return <>{children}</>
  const diff = g.viewMode === 'diff' && g.viewPath === path
  return (
    <div className="git-tabs">
      <div className="tabs">
        <button className={diff ? '' : 'on'} onClick={() => setViewMode('file')}>File</button>
        <button className={diff ? 'on' : ''} onClick={() => setViewMode('diff')}>Diff</button>
      </div>
      <div className="git-tab-body">{diff ? <DiffView path={path} file={file} rev={rev} ai={ai} /> : children}</div>
    </div>
  )
}
