import { useEffect, useState } from 'react'
import { api, type UpdateStatus } from './lib/api'

const SEEN_KEY = 'margin.seenUpdateTime'

/** Shows the self-updater's progress. Hidden in dev mode, where Vite hot-reloads instead. */
export function UpdateBar() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [dismissedFailure, setDismissedFailure] = useState<number | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)

  useEffect(() => {
    if (import.meta.env.DEV) return
    const poll = () => api.updateStatus().then(setStatus).catch(() => setStatus(null))
    poll()
    const id = setInterval(poll, 3000)
    return () => clearInterval(id)
  }, [])

  if (import.meta.env.DEV) return <span className="dim">dev (hot reload)</span>

  const fresh = status && Date.now() / 1000 - status.time < 60
  const seen = Number(localStorage.getItem(SEEN_KEY) ?? 0)
  let label: string | null = null
  if (status?.state === 'building') label = `Updating… building ${status.rev.slice(0, 7)}`
  else if (status?.state === 'restarting') label = status.message
  else if (status?.state === 'ok' && fresh && status.time > seen) {
    label = status.message
    setTimeout(() => localStorage.setItem(SEEN_KEY, String(status.time)), 8000)
  } else if (status?.state === 'failed' && dismissedFailure !== status.time)
    return (
      <button className="update-failed" title={status.message} onClick={() => setDismissedFailure(status.time)}>
        Update failed — click to dismiss
      </button>
    )

  return (
    <>
      {label && <span className="update-note">{label}</span>}
      <button
        onClick={() => api.checkForUpdate().then(() => setCheckError(null), (e) => setCheckError(String(e)))}
        title={checkError ?? 'Build and install main if it changed'}
      >
        Check for update
      </button>
      {checkError && <span className="dim">{checkError}</span>}
    </>
  )
}
