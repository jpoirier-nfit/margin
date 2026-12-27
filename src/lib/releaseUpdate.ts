/** Updating a downloaded copy from the latest published GitHub release: the states Settings, Updates shows and the flow between them (no I/O). */

export type ReleasePhase = 'downloading' | 'verifying' | 'installing'

/** What `check_release` answers. */
export interface ReleaseCheck {
  current: string
  latest: string
  newer: boolean
  tag: string
  notesUrl: string
  /** `latest` is installed already and runs after a restart. */
  restartPending: boolean
}

export type ReleaseState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'upToDate'; current: string }
  /** A newer release, waiting for the owner to install it or not. */
  | { kind: 'available'; check: ReleaseCheck }
  | { kind: 'working'; phase: ReleasePhase; version: string }
  /** Installed; Margin restarts once open notes are saved, or when the owner asks. */
  | { kind: 'installed'; version: string }
  | { kind: 'failed'; message: string }

export const IDLE: ReleaseState = { kind: 'idle' }

const PHASE_TEXT: Record<ReleasePhase, string> = {
  downloading: 'Downloading',
  verifying: 'Verifying',
  installing: 'Installing',
}

export function releaseLabel(s: ReleaseState): string | null {
  switch (s.kind) {
    case 'checking':
      return 'Checking for update…'
    case 'upToDate':
      return `Up to date (${s.current})`
    case 'available':
      return `Update available: ${s.check.latest}`
    case 'working':
      return `${PHASE_TEXT[s.phase]} ${s.version}…`
    case 'installed':
      return `Installed ${s.version}. Restart Margin to use it.`
    case 'failed':
      return `Update failed: ${s.message}`
    case 'idle':
      return null
  }
}

/** A check or an install is running, so another click does nothing. */
export const isBusy = (s: ReleaseState) => s.kind === 'checking' || s.kind === 'working'

/** The version of an update that is ready to install, or installed and waiting for a restart. */
export const readyVersion = (s: ReleaseState): string | null =>
  s.kind === 'available' ? s.check.latest : s.kind === 'installed' ? s.version : null

/** Whether an AI request may start a check: not while one runs, an install runs, the Install dialog is open (`asking`)
 *  or an install waits for a restart. The check only ever leads to the dialog; it never installs. */
export const aiMayCheck = (s: ReleaseState, asking = true) =>
  s.kind === 'idle' || s.kind === 'upToDate' || s.kind === 'failed' || (s.kind === 'available' && !asking)

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : typeof e === 'string' ? e : String(e))

export type UpdateMode = 'local' | 'release'

/** What `update_mode` answered, or `null` when it failed. Only an explicit "local" follows a checkout; anything else
 *  checks GitHub releases, whose check works in any build and always says what it found. */
export const modeFrom = (m: unknown): UpdateMode => (m === 'local' ? 'local' : 'release')

export const LOCAL_CHECK_STARTED = 'Checking main for changes. Margin rebuilds and restarts if it changed.'

/** The local updater's check: it only starts `agent.sh check-now`, so a start says so and a refusal says why. */
export async function runLocalCheck(start: () => Promise<void>, show: (message: string) => void): Promise<void> {
  try {
    await start()
    show(LOCAL_CHECK_STARTED)
  } catch (e) {
    show(errorText(e) || 'Check for update failed.')
  }
}

/** A `release-update` progress event; it only moves an install that is running. */
export function withPhase(s: ReleaseState, phase: unknown): ReleaseState {
  if (s.kind !== 'working' || typeof phase !== 'string' || !Object.prototype.hasOwnProperty.call(PHASE_TEXT, phase)) return s
  return { ...s, phase: phase as ReleasePhase }
}

export interface ReleaseDeps {
  check: () => Promise<ReleaseCheck>
  /** Installs the release `tag` the owner confirmed and resolves to its version; the backend refuses when `tag` is no longer the latest. */
  install: (tag: string) => Promise<string>
  /** Saves open notes; true when nothing unsaved is left or the owner chose to restart anyway. */
  readyToQuit: () => Promise<boolean>
  relaunch: () => Promise<void>
}

type Set = (s: ReleaseState) => void

export async function runCheck(deps: Pick<ReleaseDeps, 'check'>, set: Set): Promise<void> {
  set({ kind: 'checking' })
  try {
    const c = await deps.check()
    if (c.restartPending) set({ kind: 'installed', version: c.latest })
    else set(c.newer ? { kind: 'available', check: c } : { kind: 'upToDate', current: c.current })
  } catch (e) {
    set({ kind: 'failed', message: errorText(e) })
  }
}

/** Installs after the owner confirmed `check`, then restarts. */
export async function runInstall(deps: ReleaseDeps, check: ReleaseCheck, set: Set): Promise<void> {
  set({ kind: 'working', phase: 'downloading', version: check.latest })
  let version: string
  try {
    version = await deps.install(check.tag)
  } catch (e) {
    set({ kind: 'failed', message: errorText(e) })
    return
  }
  set({ kind: 'installed', version })
  await restart(deps, set)
}

/** Restarts into the installed version once notes are saved, or stays put if the owner keeps them open. */
export async function restart(deps: Pick<ReleaseDeps, 'readyToQuit' | 'relaunch'>, set: Set): Promise<void> {
  if (!(await deps.readyToQuit())) return
  try {
    await deps.relaunch()
  } catch (e) {
    set({ kind: 'failed', message: errorText(e) })
  }
}
