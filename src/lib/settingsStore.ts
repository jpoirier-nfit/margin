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

export function setPreview(patch: Partial<PreviewSettings>) {
  settings = { ...settings, preview: { ...settings.preview, ...patch } }
  saveSettings(settings)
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
