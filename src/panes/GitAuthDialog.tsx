import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { openGitAuthDialog, setGitAuth, useGitAuth, useGitAuthDialogOpen } from '../lib/gitAuth'
import { isValidOpRef, MAX_HOSTS, MAX_OP_REF, parseHosts, toWire, type RouteId } from '../lib/gitAuthModel'
import { useApp } from '../lib/store'

type TestResult = { ok: boolean; detail: string } | 'running'

function RouteRow({ id, label, note, checked, onChange, disabled, onTest, result }: {
  id: RouteId
  label: string
  note: string
  checked: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
  onTest: (id: RouteId) => void
  result?: TestResult
}) {
  return (
    <div className="auth-route">
      <label title={note}>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
      <button onClick={() => onTest(id)} disabled={disabled || result === 'running'}>Test</button>
      {result && (
        <span className={result !== 'running' && !result.ok ? 'auth-bad' : 'dim'}>
          {result === 'running' ? 'Testing…' : result.detail}
        </span>
      )}
    </div>
  )
}

/** Git sign-in settings: which routes Margin may try for a remote that needs a login, and for which hosts. */
export function GitAuthDialog() {
  const open = useGitAuthDialogOpen()
  const auth = useGitAuth()
  const repo = useApp().repo
  const [opRef, setOpRef] = useState(auth.opRef)
  const [hostsText, setHostsText] = useState(auth.hosts.join('\n'))
  const [results, setResults] = useState<Partial<Record<RouteId, TestResult>>>({})

  useEffect(() => {
    if (!open) return
    setOpRef(auth.opRef)
    setHostsText(auth.hosts.join('\n'))
    setResults({})
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && openGitAuthDialog(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) return null

  const ref = opRef.trim()
  const refBad = ref !== '' && !isValidOpRef(ref)
  const parsed = parseHosts(hostsText)
  const hostsBad = parsed.invalid.length > 0 || parsed.tooMany

  const onRef = (v: string) => {
    setOpRef(v)
    const t = v.trim()
    if (t === '' || isValidOpRef(t)) setGitAuth({ opRef: t })
  }
  const onHosts = (v: string) => {
    setHostsText(v)
    const p = parseHosts(v)
    if (!p.invalid.length && !p.tooMany) setGitAuth({ hosts: p.hosts })
  }
  const test = (id: RouteId) => {
    if (!repo) return setResults((r) => ({ ...r, [id]: { ok: false, detail: 'Open a repository first.' } }))
    setResults((r) => ({ ...r, [id]: 'running' }))
    api
      .gitAuthTest(repo, id, toWire(auth))
      .then((res) => setResults((r) => ({ ...r, [id]: res })))
      .catch((e) => setResults((r) => ({ ...r, [id]: { ok: false, detail: String(e) } })))
  }
  const row = { onTest: test }

  return (
    <>
      <div className="modal-backdrop" onClick={() => openGitAuthDialog(false)} />
      <div className="modal auth-dialog" role="dialog" aria-modal="true" aria-label="Git sign-in">
        <h3>Git sign-in</h3>
        <p className="dim">
          When a fetch fails because the remote needs a login, Margin can look for one in these places. A login
          is only used for the hosts listed below, only for that one fetch, and is never stored or shown.
        </p>
        <label>
          <input type="checkbox" checked={auth.enabled} onChange={(e) => setGitAuth({ enabled: e.target.checked })} />
          Try these automatically the first time an update fails for a login
        </label>
        <div className="dim">Timers and window focus never sign in. The Sign in button always works.</div>
        <RouteRow {...row} id="env" label="GH_TOKEN or GITHUB_TOKEN in Margin's environment" note="Read from the environment Margin was started with"
          checked={auth.env} onChange={(env) => setGitAuth({ env })} result={results.env} />
        <RouteRow {...row} id="gh" label="GitHub CLI (gh auth token)" note="Runs gh auth token for the remote's host"
          checked={auth.gh} onChange={(gh) => setGitAuth({ gh })} result={results.gh} />
        <RouteRow {...row} id="op" label="1Password item" note="Reads the reference below with op read; 1Password asks you to unlock"
          checked={auth.op} onChange={(op) => setGitAuth({ op })} disabled={!ref || refBad} result={results.op} />
        <input
          className="auth-input"
          value={opRef}
          maxLength={MAX_OP_REF}
          placeholder="op://vault/item/field"
          spellCheck={false}
          onChange={(e) => onRef(e.target.value)}
        />
        {refBad && <div className="auth-bad">Use op://vault/item/field (no spaces, up to {MAX_OP_REF} characters).</div>}
        <RouteRow {...row} id="ssh_agent" label="1Password SSH agent (SSH remotes)" note="Uses the agent socket 1Password creates; it asks you to approve"
          checked={auth.sshAgent} onChange={(sshAgent) => setGitAuth({ sshAgent })} result={results.ssh_agent} />
        <div>Approved hosts, one per line</div>
        <textarea
          className="auth-input"
          rows={3}
          value={hostsText}
          spellCheck={false}
          onChange={(e) => onHosts(e.target.value)}
        />
        {parsed.invalid.length > 0 && (
          <div className="auth-bad">Not a plain lowercase hostname (no scheme, path, port or user): {parsed.invalid.join(', ')}</div>
        )}
        {parsed.tooMany && <div className="auth-bad">At most {MAX_HOSTS} hosts.</div>}
        {hostsBad && <div className="dim">The list is saved once every line is valid.</div>}
        <div className="auth-actions"><button onClick={() => openGitAuthDialog(false)}>Close</button></div>
      </div>
    </>
  )
}
