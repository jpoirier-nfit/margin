import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { listen } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { api, type UpdateStatus } from './lib/api'
import { flushNotes, unsavedNotes } from './lib/noteSaver'
import {
  aiMayCheck,
  IDLE,
  isBusy,
  modeFrom,
  releaseLabel,
  restart,
  runCheck,
  runInstall,
  runLocalCheck,
  withPhase,
  type ReleaseCheck,
  type ReleaseDeps,
  type ReleaseState,
  type UpdateMode,
} from './lib/releaseUpdate'
import { confirmUnsaved } from './lib/unsavedPrompt'
import { LOCAL_CHECK_REFUSED, onUpdateCheckRequest } from './lib/updateRequest'

const SEEN_KEY = 'margin.seenUpdateTime'

const releaseDeps: ReleaseDeps = {
  check: api.checkRelease,
  install: api.installRelease,
  readyToQuit: async () => {
    await flushNotes(unsavedNotes())
    const left = unsavedNotes().length
    if (!left) return true
    const what = left === 1 ? 'A note has edits' : `${left} notes have edits`
    return confirmUnsaved(`${what} that could not be saved. Restart Margin anyway? Those edits will be lost.`)
  },
  relaunch: api.relaunchAfterUpdate,
}

/**
 * Shows update progress and the Check for update button. A build from a local checkout asks the
 * self-updater to build `main`; a downloaded build checks the latest published GitHub release and
 * installs it after the owner confirms. Hidden in dev mode, where Vite hot-reloads instead.
 */
export function UpdateBar() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [dismissedFailure, setDismissedFailure] = useState<number | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  // null until `update_mode` answers; a failed answer checks releases rather than starting a silent local check.
  const [mode, setMode] = useState<UpdateMode | null>(null)
  const [release, setRelease] = useState<ReleaseState>(IDLE)

  useEffect(() => {
    if (import.meta.env.DEV) return
    const poll = () => api.updateStatus().then(setStatus).catch(() => setStatus(null))
    poll()
    const id = setInterval(poll, 3000)
    api.updateMode().then((m) => setMode(modeFrom(m)), () => setMode(modeFrom(null)))
    return () => clearInterval(id)
  }, [])

  // margin_check_for_updates: the same check as the button, read through a ref so the request sees the current state.
  const releaseNow = useRef(release)
  releaseNow.current = release
  useEffect(() => {
    if (import.meta.env.DEV) return
    return onUpdateCheckRequest(() => {
      if (mode !== 'release') setCheckError(LOCAL_CHECK_REFUSED)
      else if (aiMayCheck(releaseNow.current)) void runCheck(releaseDeps, setRelease)
    })
  }, [mode])

  useEffect(() => {
    if (mode !== 'release') return
    const off = listen<string>('release-update', (e) => setRelease((s) => withPhase(s, e.payload)))
    return () => void off.then((f) => f())
  }, [mode])

  if (import.meta.env.DEV) return <span className="dim">dev (hot reload)</span>

  const fresh = status && Date.now() / 1000 - status.time < 60
  const seen = Number(localStorage.getItem(SEEN_KEY) ?? 0)
  let label: string | null = null
  if (status?.state === 'building') label = `Updating… building ${status.rev.slice(0, 7)}`
  else if (status?.state === 'restarting') label = status.message
  else if (status?.state === 'ok' && fresh && status.time > seen) {
    label = status.message
    setTimeout(() => localStorage.setItem(SEEN_KEY, String(status.time)), 8000)
  } else if (mode === 'local' && status?.state === 'failed' && dismissedFailure !== status.time)
    return (
      <button className="update-failed" title={status.message} onClick={() => setDismissedFailure(status.time)}>
        Update failed — click to dismiss
      </button>
    )

  if (mode === 'release') {
    const text = releaseLabel(release)
    return (
      <>
        {label && release.kind === 'idle' && <span className="update-note">{label}</span>}
        {release.kind === 'failed' ? (
          <button className="update-failed" title="Click to dismiss" onClick={() => setRelease(IDLE)}>
            {text}
          </button>
        ) : (
          text && <span className={release.kind === 'upToDate' ? 'dim' : 'update-note'}>{text}</span>
        )}
        {release.kind === 'installed' ? (
          <button onClick={() => void restart(releaseDeps, setRelease)}>Restart</button>
        ) : (
          <button
            disabled={isBusy(release)}
            onClick={() => void runCheck(releaseDeps, setRelease)}
            title="Check GitHub for a newer published release"
          >
            Check for update
          </button>
        )}
        {release.kind === 'available' && (
          <ReleaseConfirm
            check={release.check}
            onInstall={() => void runInstall(releaseDeps, release.check, setRelease)}
            onCancel={() => setRelease(IDLE)}
          />
        )}
      </>
    )
  }

  return (
    <>
      {label && <span className="update-note">{label}</span>}
      <button
        disabled={mode === null}
        onClick={() => void runLocalCheck(api.checkForUpdate, setCheckError)}
        title={checkError ?? 'Build and install main if it changed'}
      >
        Check for update
      </button>
      {checkError && <span className="dim">{checkError}</span>}
    </>
  )
}

/** Asks before installing a newer release, with a link to its release notes. */
export function ReleaseConfirm({ check, onInstall, onCancel }: { check: ReleaseCheck; onInstall: () => void; onCancel: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])
  return createPortal(
    <div className="modal-center">
      <div className="conflict" role="dialog" aria-modal="true" aria-label="Install update">
        <div className="conflict-title">Install Margin {check.latest}?</div>
        <div className="dim conflict-help">
          You have {check.current}. Margin downloads {check.tag} from GitHub, checks it against the checksum published
          with it, replaces this copy and restarts. Open notes are saved first. Releases are ad hoc signed and not
          notarized.
        </div>
        <div className="conflict-actions">
          <button className="link" onClick={onCancel}>Cancel</button>
          <button className="link" onClick={() => void openUrl(check.notesUrl)}>Release notes</button>
          <span className="spacer" />
          <button className="primary" autoFocus onClick={onInstall}>Install</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
