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

/**
 * A number that goes up when the file at `path` changed on disk, so what shows it loads again. A batch that names the
 * file counts at once; one that may hide it counts only when the file's time or size moved, so a video or PDF does not
 * restart each time the window regains focus.
 */
export function useFileRev(path: string | null, tick: number, changed: readonly string[]): number {
  const [rev, setRev] = useState(0)
  // The file as last loaded: `stamp` is undefined while it is being read and null when the file was missing.
  const [seen] = useState<{ path: string | null; stamp?: string | null }>(() => ({ path: null }))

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
  }, [path, rev]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!path) return
    if (changed.includes(path)) return setRev((r) => r + 1)
    if (!mayHideChange(path, changed)) return
    // Not cancelled by the next batch: in a busy folder that one follows at once and may not name the file either.
    api.stat(path).then((e) => {
      if (seen.path === path && seen.stamp !== undefined && seen.stamp !== stampOf(e)) setRev((r) => r + 1)
    }).catch(() => undefined)
  }, [tick]) // eslint-disable-line react-hooks/exhaustive-deps

  return rev
}
