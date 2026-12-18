import { useSyncExternalStore } from 'react'
import { api } from './api'
import { HIDDEN_KEY, defaultHidden, parseHidden, sameSpec, toSpec, type HiddenSettings, type HiddenSpec } from './hidden'
import { reloadForHiddenChange } from './gitStore'
import { onFsChanged } from './store'

let settings: HiddenSettings = parseHidden(localStorage.getItem(HIDDEN_KEY))
let sent: HiddenSpec | null = null
const listeners = new Set<() => void>()

/** Pushes the settings to the backend; when they changed, the lists reload through the usual refresh. */
async function sync() {
  const spec = toSpec(settings)
  if (sent && sameSpec(sent, spec)) return
  // The backend starts on the default settings, so the first send needs a reload only when it differs.
  const reload = sent !== null || !sameSpec(spec, toSpec(defaultHidden()))
  sent = spec
  try {
    await api.setHiddenPatterns(spec)
    if (reload) {
      onFsChanged([])
      reloadForHiddenChange()
    }
  } catch {
    sent = null
  }
}

export function setHidden(next: HiddenSettings) {
  settings = next
  localStorage.setItem(HIDDEN_KEY, JSON.stringify(settings))
  listeners.forEach((l) => l())
  void sync()
}

export const getHidden = () => settings

export function useHidden(): HiddenSettings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    getHidden,
    getHidden,
  )
}

void sync()
