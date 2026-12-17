import { useEffect, useMemo, useState } from 'react'
import { api, type Entry } from '../lib/api'
import { formatSize, timeAgo, typeLabel } from '../lib/fileKind'
import { openFile, select, useApp } from '../lib/store'
import { RepoHeader } from './RepoView'
import { HiddenNote } from './HiddenNote'

type SortKey = 'mtime' | 'name' | 'size' | 'type' | 'path'
const WINDOWS: [string, number][] = [
  ['15 min', 15 * 60],
  ['1 hour', 3600],
  ['6 hours', 6 * 3600],
  ['24 hours', 86400],
  ['7 days', 7 * 86400],
  ['All time', 0],
]
const ROW_CAP = 2000

const comparators: Record<SortKey, (a: Entry, b: Entry) => number> = {
  mtime: (a, b) => a.mtime - b.mtime,
  name: (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  size: (a, b) => a.size - b.size,
  type: (a, b) => typeLabel(a.name).localeCompare(typeLabel(b.name)),
  path: (a, b) => a.path.localeCompare(b.path),
}

export function RecentPane() {
  const app = useApp()
  const [files, setFiles] = useState<Entry[]>([])
  const [sort, setSort] = useState<SortKey>('mtime')
  const [asc, setAsc] = useState(false)
  const [windowSecs, setWindowSecs] = useState(86400)
  const [query, setQuery] = useState('')
  const [gitOnly, setGitOnly] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [reveal, setReveal] = useState(false)

  useEffect(() => {
    if (!app.root) return setFiles([])
    let live = true
    const since = windowSecs ? Date.now() / 1000 - windowSecs : 0
    // Hidden files come back flagged, so the "N hidden" count follows the same filters as the rows.
    api
      .recentFiles(app.root, 0, app.respectIgnore, since, true)
      .then((r) => live && (setFiles(r.files), setNow(Date.now())))
      .catch(() => live && setFiles([]))
    return () => {
      live = false
    }
  }, [app.root, app.respectIgnore, app.tick, windowSecs])

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  const { rows, hiddenCount } = useMemo(() => {
    const root = app.root ?? ''
    const q = query.toLowerCase()
    const cutoff = windowSecs ? now / 1000 - windowSecs : 0
    const matching = files.filter(
      (f) =>
        f.mtime >= cutoff &&
        (!gitOnly || app.git[f.path]) &&
        (!q || f.path.slice(root.length).toLowerCase().includes(q)),
    )
    const filtered = reveal ? matching : matching.filter((f) => !f.hidden)
    const cmp = comparators[sort]
    filtered.sort((a, b) => (asc ? cmp(a, b) : cmp(b, a)))
    return { rows: filtered, hiddenCount: matching.filter((f) => f.hidden).length }
  }, [files, app.git, sort, asc, windowSecs, query, gitOnly, now, app.root, reveal])

  const header = (key: SortKey, label: string) => (
    <button
      className={`th${sort === key ? ' active' : ''}`}
      onClick={() => (sort === key ? setAsc(!asc) : (setSort(key), setAsc(key !== 'mtime' && key !== 'size')))}
    >
      {label}
      {sort === key ? (asc ? ' ↑' : ' ↓') : ''}
    </button>
  )

  if (!app.root) return <div className="empty">Set a root folder above.</div>
  return (
    <div className="recent">
      <RepoHeader />
      <div className="recent-controls">
        <select value={windowSecs} onChange={(e) => setWindowSecs(Number(e.target.value))}>
          {WINDOWS.map(([label, secs]) => (
            <option key={label} value={secs}>
              {label}
            </option>
          ))}
        </select>
        <input placeholder="filter paths…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label title="Only files that differ from git HEAD">
          <input type="checkbox" checked={gitOnly} onChange={(e) => setGitOnly(e.target.checked)} />
          git changes
        </label>
      </div>
      <div className="recent-head">
        {header('name', 'Name')}
        {header('path', 'Folder')}
        {header('type', 'Type')}
        {header('size', 'Size')}
        {header('mtime', 'Modified')}
      </div>
      <div className="recent-body">
        {rows.slice(0, ROW_CAP).map((f) => {
          const rel = f.path.slice((app.root ?? '').length + 1)
          const dir = rel.slice(0, Math.max(0, rel.length - f.name.length - 1))
          const git = app.git[f.path]
          return (
            <div
              key={f.path}
              className={`recent-row${app.selected === f.path ? ' selected' : ''}${f.hidden ? ' hidden-file' : ''}`}
              onClick={() => select(f.path)}
              onDoubleClick={() => openFile(f.path, true)}
              title={f.path}
            >
              <span className={`name${git ? ` git-${git}` : ''}`}>{f.name}</span>
              <span className="dim ellipsis">{dir || '.'}</span>
              <span className="dim ellipsis">{typeLabel(f.name)}</span>
              <span className="dim ellipsis">{formatSize(f.size)}</span>
              <span className="dim ellipsis">{timeAgo(f.mtime, now)}</span>
            </div>
          )
        })}
        {rows.length > ROW_CAP && <div className="empty">Showing {ROW_CAP} of {rows.length}. Narrow the filter.</div>}
        {rows.length === 0 && <div className="empty">No files in this window.</div>}
      </div>
      <div className="recent-foot">
        {rows.length} files
        <HiddenNote count={hiddenCount} revealed={reveal} onToggle={() => setReveal(!reveal)} />
      </div>
    </div>
  )
}
