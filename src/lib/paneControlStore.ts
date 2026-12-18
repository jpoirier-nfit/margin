import { invoke } from '@tauri-apps/api/core'
import { applyOps, emptyPane, loadedOf, ownerScroll, paneReport, reload, told, type Geometry, type OpResult, type PaneModel, type PaneOp, type PaneReport } from './paneControl'

/** A mounted split pane, as `usePaneControl` registers it: measure it, scroll it. */
export interface PaneHandle {
  geometry(): Geometry | null
  scrollTo(top: number, smooth: boolean): void
}

/** The `bridge-pane` event. */
export interface PaneRequest {
  id: number
  path: string
  ops: PaneOp[]
  stopOnError: boolean
}

export interface PaneReply {
  error?: string
  model?: PaneReport
  results?: OpResult[]
}

/** The overlay models of the AI's split panes, by file, in memory only: never saved with the layout or anywhere else. */
const models = new Map<string, PaneModel>()
const seqs = new Map<string, number>()
const handles = new Map<string, PaneHandle>()
const listeners = new Set<() => void>()
let seq = 0

const notify = () => listeners.forEach((l) => l())
function set(path: string, m: PaneModel) {
  models.set(path, m)
  seqs.set(path, ++seq)
  notify()
}

export const getPane = (path: string): PaneModel | null => models.get(path) ?? null
export function subscribePanes(l: () => void) {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** The pane loaded its file, first or after the watcher saw it change; see `reload`. */
export function paneLoaded(path: string, content: string, size: number, truncated: boolean, binary: boolean, mtimeMs = 0) {
  set(path, reload(models.get(path) ?? emptyPane(), loadedOf(content, size, truncated, binary, mtimeMs)))
}

/** The pane shows an image, video, audio or PDF file: no text lines, and the stale check compares size and time only. */
export function paneMedia(path: string, size: number, mtimeMs = 0) {
  set(path, reload(models.get(path) ?? emptyPane(), { size, mtimeMs, hash: '', truncated: false, lines: [], lengths: [] }))
}

export function paneOwnerScrolled(path: string) {
  set(path, ownerScroll(models.get(path) ?? emptyPane()))
}

/** The pane was measured again: its report (visible lines, view) may differ. */
export function paneViewChanged(path: string) {
  if (!models.has(path)) return
  seqs.set(path, ++seq)
  notify()
}

export function registerPane(path: string, handle: PaneHandle) {
  handles.set(path, handle)
  return () => {
    if (handles.get(path) === handle) handles.delete(path)
  }
}

/** Forgets the models of panes no longer in the dock: closing a pane drops its overlay. */
export function prunePanes(keep: (path: string) => boolean) {
  let gone = false
  for (const path of [...models.keys()])
    if (!keep(path)) {
      models.delete(path)
      seqs.delete(path)
      gone = true
    }
  if (gone) notify()
}

export const paneReports = (): PaneReport[] =>
  [...models.entries()].map(([path, m]) => paneReport(path, m, handles.get(path)?.geometry() ?? null, seqs.get(path) ?? 0))

/**
 * Carries out a `bridge-pane` request: checks again that `path` is a split pane the AI opened (`isAiPane`), applies the
 * operations to its model in one change (one render), scrolls the pane, and answers the bridge with the model after it
 * all, notices and the owner-scroll flag included. Those start over only once the bridge says it took the answer, so
 * when the call already gave up waiting the AI still learns of them on its next call.
 */
export function handlePaneRequest(req: PaneRequest, isAiPane: (path: string) => boolean): PaneReply {
  const ok = req && typeof req.id === 'number' && typeof req.path === 'string' && Array.isArray(req.ops) && isAiPane(req.path)
  const reply: PaneReply = ok ? run(req) : { error: 'the pane is closed' }
  if (req && typeof req.id === 'number')
    void invoke<boolean>('bridge_pane_reply', { id: req.id, reply })
      .then((taken) => {
        const m = models.get(req.path)
        if (taken !== true || !reply.model || !m) return
        const after = told(m, reply.model)
        if (after !== m) set(req.path, after)
      })
      .catch(() => {})
  return reply
}

function run(req: PaneRequest): PaneReply {
  const handle = handles.get(req.path)
  const geo = handle?.geometry() ?? null
  const { model, results, scroll } = applyOps(models.get(req.path) ?? emptyPane(), req.ops, geo, req.stopOnError !== false)
  if (scroll && handle) handle.scrollTo(scroll.top, scroll.smooth)
  set(req.path, model)
  return { model: paneReport(req.path, model, geo, seqs.get(req.path) ?? 0, scroll?.top), results }
}

let lastReport = ''
/** Sends the pane models to the bridge when they changed (`bridge_report_panes`), for `margin_get_state`. */
export function pushPaneReports() {
  const reports = paneReports()
  const json = JSON.stringify(reports)
  if (json === lastReport) return
  lastReport = json
  void invoke('bridge_report_panes', { models: reports }).catch(() => {})
}
