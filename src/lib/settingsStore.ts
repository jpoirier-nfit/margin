import { useSyncExternalStore } from 'react'
import { loadSettings, saveSettings, type FileOpsSettings, type PreviewSettings, type Settings } from './settings'

let settings: Settings = loadSettings()
const listeners = new Set<() => void>()

export const getSettings = () => settings

export function setFileOps(patch: Partial<FileOpsSettings>) {
  settings = { ...settings, fileOps: { ...settings.fileOps, ...patch } }
  saveSettings(settings)
  listeners.forEach((l) => l())
}

/** Wheel and pinch streams change the preview many times a second; the save waits this long after the last change. */
export const PREVIEW_SAVE_MS = 250
let pendingSave: ReturnType<typeof setTimeout> | null = null

/** Saves a preview change that is still waiting. */
export function flushPreviewSave() {
  if (pendingSave === null) return
  clearTimeout(pendingSave)
  pendingSave = null
  saveSettings(settings)
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushPreviewSave)

const samePreview = (a: PreviewSettings, b: PreviewSettings) =>
  a.fontSize === b.fontSize && a.mediaZoom.image === b.mediaZoom.image && a.mediaZoom.video === b.mediaZoom.video

/** Changes the preview settings at once and saves them `PREVIEW_SAVE_MS` after the last change; no change, no save. */
export function setPreview(patch: Partial<PreviewSettings>) {
  const preview = { ...settings.preview, ...patch }
  if (samePreview(preview, settings.preview)) return
  settings = { ...settings, preview }
  if (pendingSave !== null) clearTimeout(pendingSave)
  pendingSave = setTimeout(flushPreviewSave, PREVIEW_SAVE_MS)
  listeners.forEach((l) => l())
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    getSettings,
    getSettings,
  )
}
