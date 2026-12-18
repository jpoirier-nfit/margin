import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { expand, getApp, openFile, type AppState } from './store'
import { noteActivity, type Activity } from './presence'
import type { BridgeStatus } from './bridgeNotice'

const DEBOUNCE_MS = 300

/** True while the note editor shows unsaved, saving, conflicted or not-saved text. */
function noteIsDirty(): boolean {
  return document.querySelector('.note-status.unsaved, .note-status.saving, .note-status.conflict, .note-status.error') !== null
}

/**
 * Whether any note has edits not on disk: the open editor's, or a note in a background tab whose
 * save on close has not landed (it stays in `dirtyNotes` until it does).
 */
export function hasUnsavedNotes(app: Pick<AppState, 'editPath' | 'dirtyNotes'>, editorDirty: boolean): boolean {
  return (app.editPath !== null && editorDirty) || app.dirtyNotes.length > 0
}

function snapshot() {
  const app = getApp() as unknown as Record<string, unknown>
  const pinned = Array.isArray(app.pinned) ? app.pinned.filter((p) => typeof p === 'string') : []
  return {
    root: getApp().root,
    selected: getApp().selected,
    editPath: getApp().editPath,
    dirty: hasUnsavedNotes(getApp(), noteIsDirty()),
    pinned,
  }
}

/** Shows `path` in the tree: selects it and expands every folder between the root and it. */
export function openFromBridge(path: string) {
  const root = getApp().root
  if (root && path.startsWith(root + '/')) {
    const parts = path.slice(root.length + 1).split('/')
    let dir = root
    for (const part of parts.slice(0, -1)) {
      dir = `${dir}/${part}`
      expand(dir)
    }
  }
  openFile(path, true, 'claude')
}

/** Pushes UI state to the backend bridge and handles its open requests. Returns a cleanup. */
export function startBridge(subscribe: (l: () => void) => () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = ''
  const push = () => {
    const snap = snapshot()
    const json = JSON.stringify(snap)
    if (json === last) return
    last = json
    void invoke('bridge_report_state', { snapshot: snap }).catch(() => {})
  }
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(push, DEBOUNCE_MS)
  }
  const unsubscribe = subscribe(schedule)
  // The note editor keeps its dirty flag in component state, so it is polled rather than subscribed.
  const poll = setInterval(schedule, 1000)
  schedule()
  const off = listen<{ path: string }>('bridge-open', (e) => openFromBridge(e.payload.path))
  const offActivity = listen<Activity>('bridge-activity', (e) => noteActivity(e.payload))
  void refreshActivity()
  return () => {
    clearTimeout(timer)
    clearInterval(poll)
    unsubscribe()
    void off.then((f) => f())
    void offActivity.then((f) => f())
  }
}

export const bridgeConnectCommand = () => invoke<string>('bridge_connect_command')
export const bridgeStatus = () => invoke<BridgeStatus | null>('bridge_status')
/** Reads the activity record (the full call count) into the presence store. */
export const refreshActivity = () => invoke<Activity | null>('bridge_activity').then(noteActivity, () => {})

/** Copies `text` without showing it. Falls back to a hidden textarea when the async API is refused. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    if (!ok) throw new Error('copy failed')
  }
}
