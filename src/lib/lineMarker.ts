import { useEffect, useSyncExternalStore } from 'react'

/** The line the owner last clicked in the preview or a split pane, 1-based. In memory only: never saved or logged. */
export interface LineMarker {
  path: string
  line: number
}

let current: LineMarker | null = null
const listeners = new Set<() => void>()

export const getLineMarker = () => current

export function setLineMarker(next: LineMarker | null) {
  if (next?.path === current?.path && next?.line === current?.line) return
  current = next
  listeners.forEach((l) => l())
}

export function subscribeLineMarker(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Drops the marker once its file is no longer shown, as `dropSelectionUnlessShown` does for the selection. */
export function dropMarkerUnlessShown(shown: (path: string) => boolean) {
  if (current && !shown(current.path)) setLineMarker(null)
}

/** The marked line of `path`, or null. A marker past the file's `lines` (the file got shorter) is dropped. */
export function useMarkedLine(path: string | null, lines: number): number | null {
  const read = () => (current && current.path === path ? current.line : null)
  const line = useSyncExternalStore(subscribeLineMarker, read, read)
  const gone = line !== null && line > lines
  useEffect(() => {
    if (gone) setLineMarker(null)
  }, [gone])
  return gone ? null : line
}
