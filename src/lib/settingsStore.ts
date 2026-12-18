import { useSyncExternalStore } from 'react'
import { loadSettings, saveSettings, type FileOpsSettings, type Settings } from './settings'
import type { WebBookmark } from './webBookmarks'

let settings: Settings = loadSettings()
const listeners = new Set<() => void>()

export const getSettings = () => settings

function update(next: Settings) {
  settings = next
  saveSettings(settings)
  listeners.forEach((l) => l())
}

export function setFileOps(patch: Partial<FileOpsSettings>) {
  update({ ...settings, fileOps: { ...settings.fileOps, ...patch } })
}

/** Replaces the web pane bookmarks; the lists come from the checks in `webBookmarks.ts`. The id counter only grows. */
export function setWebBookmarks(webBookmarks: WebBookmark[], seq = settings.webBookmarkSeq) {
  update({ ...settings, webBookmarks, webBookmarkSeq: Math.max(seq, settings.webBookmarkSeq) })
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => settings,
  )
}
