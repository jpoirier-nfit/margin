/** Settings for the whole program, saved under `margin.settings.v1`. A missing value falls back to the
 *  default field by field; a corrupt one does too, except for the switches that guard writes (`master`,
 *  `trash`), which fall back to off. Web pane bookmarks keep each sound entry (`parseBookmarks`). Loading never
 *  throws. */

import { readJson } from './persisted'
import { bookmarkSeq, parseBookmarks, type WebBookmark } from './webBookmarks'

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
  webBookmarks: WebBookmark[]
  /** The number of the last bookmark id given out (`bookmarkSeq`). */
  webBookmarkSeq: number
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
  webBookmarks: [],
  webBookmarkSeq: 0,
}

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)

/** Switches that stay off when their saved value is present but not a boolean. */
const FAIL_CLOSED: readonly (keyof FileOpsSettings)[] = ['master', 'trash']

/** Parses a saved settings string. */
export function parseSettings(raw: string | null): Settings {
  const json = readJson(raw)
  const saved = json.fileOps
  const s = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {}
  const d = DEFAULT_SETTINGS.fileOps
  const fileOps = Object.fromEntries(
    (Object.keys(d) as (keyof FileOpsSettings)[]).map((k) => [k, bool(s[k], k in s && FAIL_CLOSED.includes(k) ? false : d[k])]),
  ) as unknown as FileOpsSettings
  const webBookmarks = parseBookmarks(json.webBookmarks)
  return { fileOps, webBookmarks, webBookmarkSeq: bookmarkSeq(webBookmarks, json.webBookmarkSeq) }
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
