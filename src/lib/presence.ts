import { useEffect, useState, useSyncExternalStore } from 'react'

/**
 * What `bridge_activity` and the `bridge-activity` event carry: the last authenticated bridge call. The
 * backend records a call only after its Host, Origin, token, path and method checks pass, and owns the two
 * windows. `ageMs` is measured on the backend's monotonic clock; `lastAtMs` is the wall time, for display.
 */
export interface Activity {
  lastCall: string | null
  /** Milliseconds since the Unix epoch. */
  lastAtMs: number | null
  /** Milliseconds between the last call and the moment the backend took this record. */
  ageMs: number | null
  /** Authenticated calls since Margin started. */
  calls: number
  activeSecs: number
  connectedSecs: number
}

/** A record as received: `callAt` is the last call on the `performance.now()` clock, which a change of the
 *  wall clock does not move. */
export interface Seen extends Activity {
  callAt: number | null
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

/** The monotonic clock every age is read from. */
export const clock = () => performance.now()

export function received(a: Activity, now: number): Seen {
  return { ...a, callAt: a.ageMs === null ? null : now - a.ageMs }
}

export function presenceOf(s: Seen | null, now: number): Presence {
  if (!s || s.calls === 0 || s.callAt === null) return { kind: 'none', ageSecs: null }
  const ageMs = Math.max(0, now - s.callAt)
  const kind = ageMs < s.activeSecs * 1000 ? 'active' : ageMs < s.connectedSecs * 1000 ? 'connected' : 'idle'
  return { kind, ageSecs: Math.floor(ageMs / 1000) }
}

/** "12s", "4m", "2h". */
export function ageText(secs: number): string {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  return `${Math.floor(secs / 3600)}h`
}

/** "12s ago", "4m ago", "2h ago". */
export const agoText = (secs: number) => `${ageText(secs)} ago`

let activity: Seen | null = null
const listeners = new Set<() => void>()

/** Takes a record from the backend; an older one (fewer calls) arriving late is ignored. */
export function noteActivity(a: Activity | null) {
  if (!a || (activity && a.calls < activity.calls)) return
  activity = received(a, clock())
  listeners.forEach((l) => l())
}

export const getActivity = () => activity

export function onActivity(l: () => void): () => void {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** Whether the AI made a bridge call inside the active window: closing a tab it opened hides it instead. */
export const aiActive = (now = clock()) => presenceOf(activity, now).kind === 'active'

export function useActivity(): Seen | null {
  return useSyncExternalStore(onActivity, getActivity, getActivity)
}

/** Calls `tick` with the clock every second while `on`; returns the cleanup. */
export function tickEverySecond(on: boolean, tick: (now: number) => void): (() => void) | undefined {
  if (!on) return
  tick(clock())
  const id = setInterval(() => tick(clock()), 1000)
  return () => clearInterval(id)
}

/** The presence now, re-read every second once there has been a call. The clock is local; nothing is polled. */
export function usePresence(): Presence & { activity: Seen | null } {
  const a = useActivity()
  const [now, setNow] = useState(clock)
  const ticking = a !== null && a.calls > 0
  useEffect(() => tickEverySecond(ticking, setNow), [ticking, a])
  return { ...presenceOf(a, now), activity: a }
}
