import { useEffect, useState } from 'react'
import type { BranchInfo } from '../lib/api'
import { rev } from '../lib/compare'
import {
  lastSyncMs, setAutoSync, setBase, setCompare, setSyncMinutes, syncNow, useGit,
} from '../lib/gitStore'
import { timeAgo } from '../lib/fileKind'
import { SYNC_INTERVALS } from '../lib/persisted'
import { useApp } from '../lib/store'
import { NoRepo, RepoHeader } from './RepoView'
import { SyncFailureView } from './SyncFailureView'

function BranchRow({ b }: { b: BranchInfo }) {
  return (
    <div className="branch-row">
      <span className={`branch-name ellipsis${b.current ? ' current' : ''}`} title={b.name}>{b.name}</span>
      {b.ahead > 0 && <span className="pill up" title="Commits not yet on the upstream">up {b.ahead}</span>}
      {b.behind > 0 && <span className="pill down" title="Commits on the upstream you do not have">down {b.behind}</span>}
      {b.gone && <span className="pill gone" title="The upstream branch no longer exists">gone</span>}
      <span className="dim branch-subject ellipsis" title={b.subject}>{b.subject}</span>
      <button onClick={() => setBase(rev(b.name))} title="Use as the base">base</button>
      <button onClick={() => setCompare(rev(b.name))} title="Use as the compare side">compare</button>
    </div>
  )
}

export function GitPane() {
  const app = useApp()
  const g = useGit()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [])

  if (!app.root) return <div className="empty">Pick a root folder first.</div>
  if (!app.repo) return app.repoAnchor === null ? <div className="empty">Looking for the repository…</div> : <NoRepo />
  const info = g.loadedRepo === app.repo ? g.info : null
  if (!info) return <div className="empty">{g.changesError ?? 'Reading the repository…'}</div>
  if (!info.is_repo) return <NoRepo />

  const last = lastSyncMs(g)
  const local = info.branches.filter((b) => !b.remote)
  const remote = info.branches.filter((b) => b.remote)

  return (
    <div className="gitpane">
      <RepoHeader />
      <div className="git-head">
        <div>
          <span className="dim">On </span>
          <strong>{info.head_label}</strong>
          <span className="dim"> ({info.head_sha.slice(0, 7)})</span>
        </div>
        <div>
          <span className="dim">Default branch </span>
          <strong>{info.default_branch ?? 'none found'}</strong>
        </div>
      </div>
      <div className="sync-row">
        <button onClick={() => void syncNow()} disabled={g.syncing || info.remotes.length === 0}>
          {g.syncing ? 'Updating…' : 'Update from remote'}
        </button>
        <span className="dim">
          {info.remotes.length === 0 ? 'No remotes' : last ? `Last synced ${timeAgo(last / 1000, now)}` : 'Never synced'}
        </span>
        <label>
          <input type="checkbox" checked={g.autoSync} onChange={(e) => setAutoSync(e.target.checked)} />
          auto-sync every
        </label>
        <select value={g.syncMinutes} onChange={(e) => setSyncMinutes(Number(e.target.value))}>
          {SYNC_INTERVALS.map((m) => <option key={m} value={m}>{m} min</option>)}
        </select>
      </div>
      {g.syncError && <div className="error-text">{g.syncError}</div>}
      {g.syncFailure && <SyncFailureView failure={g.syncFailure} retrying={g.syncing} onRetry={() => void syncNow()} onSignIn={() => void syncNow({ signIn: true })} />}
      <div className="branch-list">
        <div className="branch-group">Local branches</div>
        {local.map((b) => <BranchRow key={b.name} b={b} />)}
        {local.length === 0 && <div className="dim pad">None</div>}
        <div className="branch-group">Remote branches</div>
        {remote.map((b) => <BranchRow key={b.name} b={b} />)}
        {remote.length === 0 && <div className="dim pad">None</div>}
      </div>
    </div>
  )
}
