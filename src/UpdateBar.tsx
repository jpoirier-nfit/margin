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

/** The update state App holds, so checks, progress and the Install dialog work while Settings is closed. */
export interface Updates {
  /** Vite hot-reloads instead of updating. */
  dev: boolean
  /** null until `update_mode` answers. */
  mode: UpdateMode | null
  /** What the local self-updater last wrote. */
  status: UpdateStatus | null
  release: ReleaseState
  /** What a local check or a refused AI request said. */
  message: string | null
  /** The Install dialog is open. */
  asking: boolean
  /** The owner dismissed the failure in `status`. */
  failureDismissed: boolean
  check: () => void
  ask: () => void
  cancel: () => void
  install: () => void
  restart: () => void
  dismiss: () => void
}

/**
 * A build from a local checkout asks the self-updater to build `main`; a downloaded build checks the latest
 * published GitHub release and installs it after the owner confirms. Idle in dev mode.
 */
export function useUpdates(): Updates {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [dismissedFailure, setDismissedFailure] = useState<number | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  // A failed `update_mode` checks releases rather than starting a silent local check.
  const [mode, setMode] = useState<UpdateMode | null>(null)
  const [release, setRelease] = useState<ReleaseState>(IDLE)
  const [asking, setAsking] = useState(false)

  useEffect(() => {
    if (import.meta.env.DEV) return
    const poll = () => api.updateStatus().then(setStatus).catch(() => setStatus(null))
    poll()
    const id = setInterval(poll, 3000)
    api.updateMode().then((m) => setMode(modeFrom(m)), () => setMode(modeFrom(null)))
    return () => clearInterval(id)
  }, [])

  const checkRelease = () =>
    void runCheck(releaseDeps, (s) => {
      setRelease(s)
      setAsking(s.kind === 'available')
    })

  // margin_check_for_updates: the same check as the button, read through a ref so the request sees the current state.
  const now = useRef({ release, asking })
  now.current = { release, asking }
  useEffect(() => {
    if (import.meta.env.DEV) return
    return onUpdateCheckRequest(() => {
      if (mode !== 'release') setMessage(LOCAL_CHECK_REFUSED)
      else if (aiMayCheck(now.current.release, now.current.asking)) checkRelease()
    })
  }, [mode])

  useEffect(() => {
    if (mode !== 'release') return
    const off = listen<string>('release-update', (e) => setRelease((s) => withPhase(s, e.payload)))
    return () => void off.then((f) => f())
  }, [mode])

  return {
    dev: import.meta.env.DEV,
    mode,
    status,
    release,
    message,
    asking,
    failureDismissed: status !== null && status.time === dismissedFailure,
    check: () => (mode === 'release' ? checkRelease() : void runLocalCheck(api.checkForUpdate, setMessage)),
    ask: () => setAsking(true),
    cancel: () => setAsking(false),
    install: () => {
      setAsking(false)
      if (release.kind === 'available') void runInstall(releaseDeps, release.check, setRelease)
    },
    restart: () => void restart(releaseDeps, setRelease),
    dismiss: () => {
      if (message === LOCAL_CHECK_REFUSED) setMessage(null)
      else if (release.kind === 'failed') setRelease(IDLE)
      else setDismissedFailure(status?.time ?? null)
    },
  }
}

const runningText = (s: UpdateStatus | null): string | null =>
  s?.state === 'building' ? `Updating… building ${s.rev.slice(0, 7)}` : s?.state === 'restarting' ? s.message : null

export interface UpdateNotice {
  text: string
  title?: string
  canDismiss: boolean
}

/** What must be seen without opening Settings: an update in progress, a failure, or a refused AI request. */
export function updateNotice({ mode, status, release, message, failureDismissed }: Updates): UpdateNotice | null {
  if (message === LOCAL_CHECK_REFUSED) return { text: message, canDismiss: true }
  if (release.kind === 'working' || release.kind === 'failed') return { text: releaseLabel(release)!, canDismiss: release.kind === 'failed' }
  const running = runningText(status)
  if (running) return { text: running, canDismiss: false }
  if (mode === 'local' && status?.state === 'failed' && !failureDismissed) return { text: 'Update failed', title: status.message, canDismiss: true }
  return null
}

/** The strip under the toolbar for `updateNotice`, and the Install dialog. Nothing when idle or up to date. */
export function UpdateNotices({ updates: u }: { updates: Updates }) {
  const notice = updateNotice(u)
  return (
    <>
      {notice && (
        <div className="update-strip" role="status">
          <span className={notice.canDismiss ? undefined : 'update-note'} title={notice.title}>{notice.text}</span>
          {notice.canDismiss && <button onClick={u.dismiss}>Dismiss</button>}
        </div>
      )}
      {u.asking && u.release.kind === 'available' && <ReleaseConfirm check={u.release.check} onInstall={u.install} onCancel={u.cancel} />}
    </>
  )
}

/** The Updates section in Settings: the version text, Check for update, and what to do with an update that is ready. */
export function UpdateSection({ updates: u }: { updates: Updates }) {
  const { mode, status, release } = u
  const fresh = status !== null && Date.now() / 1000 - status.time < 60
  const local =
    runningText(status) ??
    (status?.state === 'ok' && (mode === 'local' || fresh) ? status.message : null) ??
    (mode === 'local' && status?.state === 'failed' ? 'Update failed' : null)
  const text = releaseLabel(release) ?? local
  return (
    <section>
      <div className="settings-title">Updates</div>
      {u.dev ? (
        <span className="dim">dev (hot reload)</span>
      ) : (
        <>
          {text && <div className="settings-update" title={status?.state === 'failed' ? status.message : undefined}>{text}</div>}
          {release.kind === 'available' && <button className="settings-link" onClick={u.ask}>Install {release.check.latest}...</button>}
          {release.kind === 'installed' ? (
            <button className="settings-link" onClick={u.restart}>Restart</button>
          ) : (
            <button
              className="settings-link"
              disabled={mode === null || isBusy(release)}
              onClick={u.check}
              title={mode === 'local' ? 'Build and install main if it changed' : 'Check GitHub for a newer published release'}
            >
              Check for update
            </button>
          )}
          {u.message && <span className="dim settings-help">{u.message}</span>}
        </>
      )}
    </section>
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
