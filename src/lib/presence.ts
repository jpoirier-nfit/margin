import { useEffect, useState, useSyncExternalStore } from 'react'

/**
 * What `bridge_activity` and the `bridge-activity` event carry: the last authenticated bridge call. The
 * backend records a call only after its Host, Origin and token checks pass, and owns the two windows.
 */
export interface Activity {
  lastCall: string | null
  /** Milliseconds since the Unix epoch. */
  lastAtMs: number | null
  /** Authenticated calls since Margin started. */
  calls: number
  activeSecs: number
  connectedSecs: number
}

/** `active` is a call inside the active window, `connected` one inside the connected window, `idle` older. */
export type PresenceKind = 'none' | 'active' | 'connected' | 'idle'

export interface Presence {
  kind: PresenceKind
  /** Whole seconds since the last call; null with no call this session. */
  ageSecs: number | null
}

export const PRESENCE_LABEL: Record<PresenceKind, string> = {
  none: 'AI not connected',
  active: 'AI active',
  connected: 'AI connected',
  idle: 'AI idle',
}

export function presenceOf(a: Activity | null, nowMs: number): Presence {
  if (!a || a.calls === 0 || a.lastAtMs === null) return { kind: 'none', ageSecs: null }
  const ageMs = Math.max(0, nowMs - a.lastAtMs)
  const kind = ageMs < a.activeSecs * 1000 ? 'active' : ageMs < a.connectedSecs * 1000 ? 'connected' : 'idle'
  return { kind, ageSecs: Math.floor(ageMs / 1000) }
}

/** "12s ago", "4m ago", "2h ago". */
export function agoText(secs: number): string {
  if (secs < 60) return `${secs}s ago`
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`
  return `${Math.floor(secs / 3600)}h ago`
}

let activity: Activity | null = null
const listeners = new Set<() => void>()

/** Takes a record from the backend; an older one (fewer calls) arriving late is ignored. */
export function noteActivity(a: Activity | null) {
  if (!a || (activity && a.calls < activity.calls)) return
  activity = a
  listeners.forEach((l) => l())
}

export const getActivity = () => activity

/** Whether the AI made a bridge call inside the active window: closing a tab it opened hides it instead. */
export const aiActive = (nowMs = Date.now()) => presenceOf(activity, nowMs).kind === 'active'

export function useActivity(): Activity | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => activity,
  )
}

/** The presence now, re-read every second once there has been a call. The clock is local; nothing is polled. */
export function usePresence(): Presence & { activity: Activity | null } {
  const a = useActivity()
  const [now, setNow] = useState(() => Date.now())
  const ticking = a !== null && a.calls > 0
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking, a])
  return { ...presenceOf(a, now), activity: a }
}
