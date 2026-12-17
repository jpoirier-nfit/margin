/** Settings for the whole program, saved under `margin.settings.v1`. A missing or corrupt value
 *  falls back to the defaults field by field, and loading never throws. */

import { readJson } from './persisted'

export const SETTINGS_KEY = 'margin.settings.v1'

/** Mirrors `FileOpsFlags` in `lib.rs`; the backend refuses an operation whose switch is off. */
export interface FileOpsSettings {
  master: boolean
  move: boolean
  copy: boolean
  rename: boolean
  newFolder: boolean
  trash: boolean
  /** Off: new files are notes (.md, .markdown, .txt). On: any name. */
  newFileAnyType: boolean
}

export interface Settings {
  fileOps: FileOpsSettings
}

export const DEFAULT_SETTINGS: Settings = {
  fileOps: {
    master: true,
    move: true,
    copy: true,
    rename: true,
    newFolder: true,
    trash: true,
    newFileAnyType: false,
  },
}

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)

/** Parses a saved settings string. */
export function parseSettings(raw: string | null): Settings {
  const saved = readJson(raw).fileOps
  const s = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {}
  const d = DEFAULT_SETTINGS.fileOps
  const fileOps = Object.fromEntries(
    (Object.keys(d) as (keyof FileOpsSettings)[]).map((k) => [k, bool(s[k], d[k])]),
  ) as unknown as FileOpsSettings
  return { fileOps }
}

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>

export function loadSettings(store: KeyValueStore = localStorage): Settings {
  try {
    return parseSettings(store.getItem(SETTINGS_KEY))
  } catch {
    return parseSettings(null)
  }
}

export function saveSettings(settings: Settings, store: KeyValueStore = localStorage) {
  store.setItem(SETTINGS_KEY, JSON.stringify(settings))
}
