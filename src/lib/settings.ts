/** Settings for the whole program, saved under `margin.settings.v1`. A missing value falls back to the
 *  default field by field; a corrupt one does too, except for the switches that guard writes (`master`,
 *  `trash`), web panes (`webPanes`) and what the AI sees (`aiPanels`), which fall back to off. Web pane bookmarks keep each sound entry (`parseBookmarks`). Loading never
 *  throws. */

import { DEFAULT_KEYBINDS, parseKeybinds, type Keybinds } from './keys'
import { isRecord, readJson } from './persisted'
import { bookmarkSeq, parseBookmarks, type WebBookmark } from './webBookmarks'
import { clampFont, FONT_DEFAULT, parseSavedZoom, type SavedZoom } from './zoom'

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

/** Media types that keep their own saved zoom. */
export type MediaType = 'image' | 'video'

/** The text preview font size in pixels, and the zoom a newly shown image or video starts at. */
export interface PreviewSettings {
  fontSize: number
  mediaZoom: Record<MediaType, SavedZoom>
}

export interface Settings {
  fileOps: FileOpsSettings
  preview: PreviewSettings
  webBookmarks: WebBookmark[]
  /** The number of the last bookmark id given out (`bookmarkSeq`). */
  webBookmarkSeq: number
  /** Hold the right button and drag over a web pane's page to go back or forward. */
  webGestures: boolean
  /** Web panes may open. Off closes them and hides the bookmarks, which stay saved (`switchWebPanes`). */
  webPanes: boolean
  /** The AI may take a picture of any visible pane (`panelPicture.ts`), not only the split panes it opened. */
  aiPanels: boolean
  /** The keys the owner can change. */
  keybinds: Keybinds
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
  preview: { fontSize: FONT_DEFAULT, mediaZoom: { image: 'fit', video: 'fit' } },
  webBookmarks: [],
  webBookmarkSeq: 0,
  webGestures: true,
  webPanes: true,
  aiPanels: true,
  keybinds: DEFAULT_KEYBINDS,
}

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)

/** Switches that stay off when their saved value is present but not a boolean. */
const FAIL_CLOSED: readonly (keyof FileOpsSettings)[] = ['master', 'trash']

/** A font size or zoom that is not a finite number, or out of range, falls back or is clamped. */
function parsePreview(saved: unknown): PreviewSettings {
  const p = isRecord(saved) ? saved : {}
  const zoom = isRecord(p.mediaZoom) ? p.mediaZoom : {}
  return {
    fontSize: clampFont(p.fontSize),
    mediaZoom: { image: parseSavedZoom(zoom.image), video: parseSavedZoom(zoom.video) },
  }
}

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
  return {
    fileOps,
    preview: parsePreview(json.preview),
    webBookmarks,
    webBookmarkSeq: bookmarkSeq(webBookmarks, json.webBookmarkSeq),
    webGestures: bool(json.webGestures, DEFAULT_SETTINGS.webGestures),
    webPanes: bool(json.webPanes, 'webPanes' in json ? false : DEFAULT_SETTINGS.webPanes),
    aiPanels: bool(json.aiPanels, 'aiPanels' in json ? false : DEFAULT_SETTINGS.aiPanels),
    keybinds: parseKeybinds(json.keybinds),
  }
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
