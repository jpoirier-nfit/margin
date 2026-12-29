import { useSyncExternalStore } from 'react'
import { loadSettings, saveSettings, type FileOpsSettings, type PreviewSettings, type Settings } from './settings'
import { refuseBind, type BindId, type KeyBind } from './keys'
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

export function setWebGestures(webGestures: boolean) {
  update({ ...settings, webGestures })
}

/** Saves the web pane switch only; `switchWebPanes` also closes the open panes. */
export function setWebPanes(webPanes: boolean) {
  update({ ...settings, webPanes })
}

export function setAiPanels(aiPanels: boolean) {
  update({ ...settings, aiPanels })
}

/** Changes a key; when something else has it, nothing changes and the answer is the line that says what. */
export function setKeybind(id: BindId, bind: KeyBind): string | null {
  const refused = refuseBind(id, bind, settings.keybinds)
  if (!refused) update({ ...settings, keybinds: { ...settings.keybinds, [id]: bind } })
  return refused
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
