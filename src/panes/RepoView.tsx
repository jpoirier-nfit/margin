import { openFromBridge } from '../lib/bridge'
import { useGit } from '../lib/gitStore'
import { anchorFor, repoName } from '../lib/repoSelect'
import { useApp } from '../lib/store'

/** The folder git is looking at, named for the "not a git repo" messages. */
function useAnchor() {
  const app = useApp()
  return anchorFor(app.root, app.selected)
}

/** One line naming the repository a pane reads and its branch; the path is the tooltip. */
export function RepoHeader() {
  const app = useApp()
  const g = useGit()
  const anchor = useAnchor()
  if (app.repo) {
    const branch = g.loadedRepo === app.repo ? g.info?.head_label : null
    return (
      <div className="repo-head" title={app.repo}>
        repo: <strong>{repoName(app.repo)}</strong>{branch ? <>, branch: <strong>{branch}</strong></> : null}
      </div>
    )
  }
  if (app.repoAnchor === null || !anchor) return null
  return <div className="repo-head" title={anchor}>Not a git repo: {repoName(anchor)}</div>
}

/** Shown in a git pane when the selection is outside any repository: says so and lists the repositories under the root. */
export function NoRepo() {
  const app = useApp()
  const anchor = useAnchor()
  const scan = app.scan && app.scan.root === app.root ? app.scan : null
  return (
    <div className="no-repo">
      <div className="empty" title={anchor ?? undefined}>Not a git repo: {anchor ? repoName(anchor) : ''}</div>
      {scan && scan.repos.length > 0 && (
        <>
          <div className="branch-group">Repositories under {app.root ? repoName(app.root) : ''}</div>
          <div className="repo-list">
            {scan.repos.map((r) => (
              <button key={r.path} className="repo-item ellipsis" title={r.path} onClick={() => openFromBridge(r.path)}>
                {r.name}
                <span className="dim"> {app.root ? r.path.slice(app.root.length + 1) : r.path}</span>
              </button>
            ))}
            {scan.truncated && <div className="dim pad">The search stopped early; open a folder closer to the repository.</div>}
          </div>
        </>
      )}
    </div>
  )
}
