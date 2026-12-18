import { invoke } from '@tauri-apps/api/core'

/**
 * The most selected text sent to the backend: one character past the 8 KiB it keeps (`MAX_SELECTION_BYTES` in
 * `bridge.rs`), so it can tell the text was cut. The selection stays in memory: it is never saved or logged.
 */
export const SELECTION_SEND_CHARS = 8 * 1024 + 1
const PUSH_MS = 150

/** The owner's text selection in the preview or a split pane. Lines are 1-based, null where the view has none. */
export interface ViewerSelection {
  path: string
  startLine: number | null
  endLine: number | null
  text: string
}

const newlines = (s: string) => s.split('\n').length - 1

/** Cuts to `max` UTF-16 units without leaving half a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max
  return text.slice(0, end)
}

/**
 * A selection of `text` in `path`. `before` is the file's text ahead of the selection, when the view shows the file's
 * lines as they are (code, the note editor); null gives no line numbers. A selection of nothing is null.
 */
export function buildSelection(path: string, before: string | null, text: string): ViewerSelection | null {
  if (text === '') return null
  const startLine = before === null ? null : newlines(before) + 1
  const endLine = startLine === null ? null : startLine + newlines(text.replace(/\n$/, ''))
  return { path, startLine, endLine, text: cut(text, SELECTION_SEND_CHARS) }
}

let current: ViewerSelection | null = null
let timer: ReturnType<typeof setTimeout> | undefined

const same = (a: ViewerSelection | null, b: ViewerSelection | null) =>
  a === b || (!!a && !!b && a.path === b.path && a.startLine === b.startLine && a.endLine === b.endLine && a.text === b.text)

export const getViewerSelection = () => current

/** Takes a new selection (or none) and sends it to the backend shortly after it settles. */
export function noteSelection(sel: ViewerSelection | null) {
  if (same(sel, current)) return
  current = sel
  clearTimeout(timer)
  timer = setTimeout(() => void invoke('bridge_report_selection', { selection: current }).catch(() => {}), PUSH_MS)
}

/** Drops the selection once its file is no longer shown: its tab was switched away from or closed, or its pane closed. */
export function dropSelectionUnlessShown(shown: (path: string) => boolean) {
  if (current && !shown(current.path)) noteSelection(null)
}
