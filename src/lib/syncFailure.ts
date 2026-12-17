/** What a failed fetch looks like to the UI, and how long auto-sync leaves the remote alone afterwards. */

export type SyncFailureKind = 'auth_required' | 'offline' | 'remote_gone' | 'timeout' | 'other'

export interface SyncFailure {
  kind: SyncFailureKind
  message: string
  hint: string
  raw: string
}

const KINDS: SyncFailureKind[] = ['auth_required', 'offline', 'remote_gone', 'timeout', 'other']

const MINUTE = 60_000

/** How long automatic syncs wait after a failure of each kind. A login problem does not fix itself. */
export const BACKOFF_MS: Record<SyncFailureKind, number> = {
  auth_required: 30 * MINUTE,
  remote_gone: 30 * MINUTE,
  timeout: 5 * MINUTE,
  offline: MINUTE,
  other: MINUTE,
}

export const backoffMs = (kind: SyncFailureKind) => BACKOFF_MS[kind]

/**
 * Identifies a repository's remotes for the backoff: name and fetch URL of each, so renaming a remote or
 * changing its URL (https to ssh, say) ends the wait. URLs arrive with credentials already redacted.
 */
export const remotesKey = (remotes: { name: string; url: string }[]) =>
  remotes.map((r) => `${r.name}\t${r.url}`).sort().join('\n')

/** Only an unexplained failure is an alarm; the others are conditions the owner can act on at leisure. */
export const isAlarming = (kind: SyncFailureKind) => kind === 'other'

/** Reads what the backend rejected with; anything that is not a failure object becomes `other`. */
export function toSyncFailure(e: unknown): SyncFailure {
  if (e && typeof e === 'object') {
    const o = e as Record<string, unknown>
    if (KINDS.includes(o.kind as SyncFailureKind) && typeof o.message === 'string') {
      return {
        kind: o.kind as SyncFailureKind,
        message: o.message,
        hint: typeof o.hint === 'string' ? o.hint : '',
        raw: typeof o.raw === 'string' ? o.raw : '',
      }
    }
  }
  const raw = typeof e === 'string' ? e : e instanceof Error ? e.message : ''
  return { kind: 'other', message: "Can't sync: git reported an error.", hint: 'Open Details for the full message.', raw }
}

export interface HintPart {
  text: string
  /** A command the owner can copy. */
  code: boolean
}

/** Splits a hint on its backtick spans so each command can get a Copy button. */
export function hintParts(hint: string): HintPart[] {
  return hint
    .split('`')
    .map((text, i) => ({ text, code: i % 2 === 1 }))
    .filter((p) => p.text !== '')
}
