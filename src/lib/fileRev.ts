import { useEffect, useState } from 'react'
import { api, type Entry } from './api'
import { BATCH_CAP } from './gitCache'
import { isWithin } from './repoSelect'

/**
 * Whether a batch that does not name `path` may still hide a change to it: the watcher cuts a batch at `BATCH_CAP`
 * paths, names only a folder when the system dropped events below it, and an empty batch (window focus) names nothing.
 */
export const mayHideChange = (path: string, changed: readonly string[]) =>
  changed.length === 0 || changed.length >= BATCH_CAP || changed.some((p) => isWithin(p, path))

const stampOf = (e: Entry) => `${e.mtime}:${e.size}`

/** How often a shown file is checked on disk. */
export const POLL_MS = 500

/**
 * A number that goes up when the file at `path` changed on disk, so what shows it loads again. A batch that names the
 * file counts at once; one that may hide it counts only when the file's time or size moved, so a video or PDF does not
 * restart each time the window regains focus. The file is also checked every `POLL_MS` and when the window shows again:
 * the watcher follows only the active root, names real paths (not one through a symlink), skips some folders and holds
 * a busy folder's batch for up to 2 s.
 */
export function useFileRev(path: string | null, tick: number, changed: readonly string[]): number {
  const [named, setNamed] = useState(0)
  const [moved, setMoved] = useState(0)
  // The file as last loaded: `stamp` is undefined while it is being read and null when the file was missing.
  const [seen] = useState<{ path: string | null; stamp?: string | null }>(() => ({ path: null }))

  /** Counts a change when the file's time or size moved since it was loaded. A missing file is left as shown. */
  const check = (at: string) =>
    api.stat(at).then((e) => {
      const stamp = stampOf(e)
      if (seen.path !== at || seen.stamp === undefined || seen.stamp === stamp) return
      // Kept as the new baseline: it was read before the reload, so a write during the reload still counts.
      seen.stamp = stamp
      setMoved((n) => n + 1)
    }).catch(() => undefined)

  useEffect(() => {
    seen.path = path
    seen.stamp = undefined
    if (!path) return
    let live = true
    api.stat(path).then((e) => stampOf(e), () => null).then((stamp) => {
      if (live) seen.stamp = stamp
    })
    return () => {
      live = false
    }
  }, [path, named]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!path) return
    if (changed.includes(path)) return setNamed((n) => n + 1)
    // Not cancelled by the next batch: in a busy folder that one follows at once and may not name the file either.
    if (mayHideChange(path, changed)) void check(path)
  }, [tick]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!path) return
    let busy = false // a slow disk gets one check at a time
    const poll = () => {
      if (busy) return
      busy = true
      void check(path).then(() => {
        busy = false
      })
    }
    const timer = setInterval(poll, POLL_MS)
    // Timers slow down while the window is hidden, so coming back checks at once.
    const page = globalThis.document as Document | undefined
    page?.addEventListener('visibilitychange', poll)
    return () => {
      clearInterval(timer)
      page?.removeEventListener('visibilitychange', poll)
    }
  }, [path]) // eslint-disable-line react-hooks/exhaustive-deps

  return named + moved
}
