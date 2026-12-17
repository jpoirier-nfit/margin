import { useEffect, useRef, useState } from 'react'
import type { ChangedFile, GitInfo } from '../lib/api'
import { describeCompare, rev, type Mode, type RefSel } from '../lib/compare'
import {
  canSwap, markReviewed, openDiff, reviewedFor, selectionFor, setBase, setCompare, setMode, swap, useGit,
} from '../lib/gitStore'
import { useApp } from '../lib/store'
import { NoRepo, RepoHeader } from './RepoView'
import { visibleRange } from '../lib/windowing'
import { HiddenNote } from './HiddenNote'

const STATUS: Record<ChangedFile['status'], { letter: string; cls: string }> = {
  added: { letter: 'A', cls: 'st-a' },
  modified: { letter: 'M', cls: 'st-m' },
  deleted: { letter: 'D', cls: 'st-d' },
  renamed: { letter: 'R', cls: 'st-r' },
}

const encode = (r: RefSel) => (r.kind === 'rev' ? (r.value === 'HEAD' ? 'special:head' : `rev:${r.value}`) : `special:${r.kind}`)

function RefPicker({ role, value, info, reviewedSha, onChange }: {
  role: 'base' | 'compare'
  value: RefSel
  info: GitInfo
  reviewedSha: string | null
  onChange: (r: RefSel) => void
}) {
  const local = info.branches.filter((b) => !b.remote).map((b) => b.name)
  const remote = info.branches.filter((b) => b.remote).map((b) => b.name)
  const known = new Set([...local, ...remote, ...info.tags].map((n) => `rev:${n}`))
  const encoded = encode(value)
  const isCustom = value.kind === 'rev' && value.value !== 'HEAD' && !known.has(encoded)
  const [other, setOther] = useState(false)
  const showOther = other || isCustom
  const [text, setText] = useState(isCustom ? (value as { value: string }).value : '')
  const selectValue = showOther ? 'other' : encoded

  const change = (v: string) => {
    if (v === 'other') return setOther(true)
    setOther(false)
    if (v === 'special:head') onChange(rev('HEAD'))
    else if (v === 'special:worktree') onChange({ kind: 'worktree' })
    else if (v === 'special:reviewed') onChange({ kind: 'reviewed' })
    else onChange(rev(v.slice(4)))
  }

  return (
    <div className="picker">
      <label className="picker-label">
        {role === 'base' ? 'BASE (compare from)' : 'COMPARE (to)'}
        <select value={selectValue} onChange={(e) => change(e.target.value)}>
          <optgroup label="Special">
            {role === 'compare' && <option value="special:worktree">Working tree</option>}
            {role === 'base' && (
              <option value="special:reviewed" disabled={!reviewedSha}>
                {reviewedSha ? `Last reviewed commit (${reviewedSha.slice(0, 7)})` : 'Last reviewed commit (none marked yet)'}
              </option>
            )}
            <option value="special:head">Current commit (HEAD)</option>
          </optgroup>
          {local.length > 0 && (
            <optgroup label="Local branches">
              {local.map((n) => <option key={n} value={`rev:${n}`}>{n}</option>)}
            </optgroup>
          )}
          {remote.length > 0 && (
            <optgroup label="Remote branches">
              {remote.map((n) => <option key={n} value={`rev:${n}`}>{n}</option>)}
            </optgroup>
          )}
          {info.tags.length > 0 && (
            <optgroup label="Tags">
              {info.tags.map((n) => <option key={n} value={`rev:${n}`}>{n}</option>)}
            </optgroup>
          )}
          <optgroup label="Other">
            <option value="other">Other commit…</option>
          </optgroup>
        </select>
      </label>
      {showOther && (
        <input
          className="picker-other"
          value={text}
          placeholder="Commit, branch or tag, then Enter"
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && text.trim() && onChange(rev(text.trim()))}
        />
      )}
    </div>
  )
}

function FileRow({ f, selected, dim, onOpen, onKeep }: { f: ChangedFile; selected: boolean; dim: boolean; onOpen: () => void; onKeep: () => void }) {
  const st = STATUS[f.status]
  const cut = f.path.lastIndexOf('/')
  const dir = cut >= 0 ? f.path.slice(0, cut + 1) : ''
  const name = f.path.slice(cut + 1)
  return (
    <div className={`change-row${selected ? ' selected' : ''}${dim ? ' hidden-file' : ''}`} onClick={onOpen} onDoubleClick={onKeep} title={f.old_path ? `${f.old_path} -> ${f.path}` : f.path}>
      <span className={`st ${st.cls}`}>{st.letter}</span>
      <span className="change-path ellipsis">
        <span className="dim">{dir}</span>
        {name}
      </span>
      {f.binary ? (
        <span className="dim">binary</span>
      ) : (
        <span className="counts">
          <span className="plus">+{f.added ?? 0}</span> <span className="minus">{'\u2212'}{f.deleted ?? 0}</span>
        </span>
      )}
    </div>
  )
}

const ROW_HEIGHT = 24

/** Only the rows in view are in the DOM; the list can hold thousands of files. */
function ChangeList({ files, dimmed, repo, selected, onOpen, onKeep }: {
  files: ChangedFile[]
  dimmed: Set<string>
  repo: string
  selected: string | null
  onOpen: (abs: string) => void
  onKeep: (abs: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight })
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const { start, end } = visibleRange(view.top, view.height, ROW_HEIGHT, files.length)
  return (
    <div
      ref={box}
      className="change-list"
      onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
    >
      <div style={{ height: start * ROW_HEIGHT }} />
      {files.slice(start, end).map((f) => {
        const abs = `${repo}/${f.path}`
        return <FileRow key={f.path} f={f} selected={selected === abs} dim={dimmed.has(f.path)} onOpen={() => onOpen(abs)} onKeep={() => onKeep(abs)} />
      })}
      <div style={{ height: (files.length - end) * ROW_HEIGHT }} />
    </div>
  )
}

export function ChangesPane() {
  const app = useApp()
  const g = useGit()
  const [reveal, setReveal] = useState(false)
  const repo = app.repo
  if (!app.root) return <div className="empty">Pick a root folder to see its changes.</div>
  if (!repo) return app.repoAnchor === null ? <div className="empty">Looking for the repository…</div> : <NoRepo />
  if (g.loadedRepo !== repo || !g.info) {
    return <div className="empty">{g.changesError ?? 'Reading the repository…'}</div>
  }
  if (!g.info.is_repo) return <NoRepo />
  const sel = selectionFor(g, repo)
  if (!sel) return <div className="empty">Reading the repository…</div>
  const reviewedSha = reviewedFor(g, repo)
  const hiddenFiles = g.changes?.hidden_files ?? []
  const hiddenPaths = new Set(hiddenFiles.map((f) => f.path))
  const shown = reveal && hiddenFiles.length
    ? [...(g.changes?.files ?? []), ...hiddenFiles].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    : (g.changes?.files ?? [])

  return (
    <div className="changes">
      <RepoHeader />
      <div className="compare-bar">
        <div className="compare-pickers">
          <RefPicker role="base" value={sel.base} info={g.info} reviewedSha={reviewedSha} onChange={setBase} />
          <button
            className="swap"
            onClick={swap}
            disabled={!canSwap(sel)}
            title={canSwap(sel) ? 'Swap base and compare' : 'Swap is unavailable while either side is the working tree or the reviewed commit'}
          >
            {'\u21C4'}
          </button>
          <RefPicker role="compare" value={sel.compare} info={g.info} reviewedSha={reviewedSha} onChange={setCompare} />
        </div>
        <div className="compare-mode">
          <select value={sel.mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="since_fork">Since it branched</option>
            <option value="direct">Exact difference</option>
          </select>
          <button onClick={markReviewed} title="Remember the current commit as the last reviewed one">Mark reviewed</button>
        </div>
        <div className="compare-sentence">{describeCompare(sel, g.changes, reviewedSha)}</div>
      </div>
      {g.changesError ? (
        <div className="error-text">{g.changesError}</div>
      ) : !g.changes ? (
        <div className="empty">Comparing…</div>
      ) : shown.length === 0 ? (
        <div className="empty">No changes between these two points.</div>
      ) : (
        <ChangeList files={shown} dimmed={hiddenPaths} repo={repo} onKeep={(abs) => openDiff(abs, true)} selected={app.selected} onOpen={openDiff} />
      )}
      {g.changes && !g.changesError && hiddenFiles.length > 0 && (
        <div className="recent-foot">
          <HiddenNote count={hiddenFiles.length} revealed={reveal} onToggle={() => setReveal(!reveal)} />
        </div>
      )}
    </div>
  )
}
