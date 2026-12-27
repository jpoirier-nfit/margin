import { api } from './api'
import { rememberClosed, takeClosed, type ClosedTab } from './closedTabs'
import { getDock, splitPath } from './dock'
import { isTextEntry, isWebContent } from './keys'
import { isSplitPane } from './panes'
import { getApp, reopenFileTab } from './store'
import { isHiddenTab } from './tabs'
import { splitTab } from './tabSplit'

/** The owner closed a split pane with its x: it is remembered with the side it was opened on, then closed. */
export function closeSplitByOwner(params: Record<string, unknown> | undefined, close: () => void) {
  const { root } = getApp()
  if (root && typeof params?.path === 'string')
    rememberClosed({ kind: 'split', root, path: params.path, direction: params.direction === 'below' ? 'below' : 'right' })
  close()
}

const isOpen = (c: ClosedTab) =>
  c.kind === 'tab'
    ? getApp().tabs.tabs.some((t) => t.path === c.path && !isHiddenTab(t))
    : (getDock()?.panels.some((p) => isSplitPane(p.id) && splitPath(p) === c.path) ?? false)

/** Reopens the newest closed tab of the open root, passing over files that are gone or open again. One that finds no
 *  room (the tab or split pane cap, which shows its notice) stays next in line. */
async function reopenNext() {
  for (;;) {
    const { root } = getApp()
    const next = root ? takeClosed(root) : null
    if (!next) return
    if (isOpen(next)) continue
    if (!(await api.stat(next.path).then(() => true, () => false))) continue
    const opened =
      getApp().root === root && (next.kind === 'tab' ? reopenFileTab(next.path, next.index) : splitTab(next.path, next.direction))
    if (!opened) rememberClosed(next)
    return
  }
}

let running: Promise<void> = Promise.resolve()

/** Reopens the most recently closed file tab or split pane. Quick repeats run one after another. */
export const reopenClosedTab = (): Promise<void> => (running = running.then(reopenNext, reopenNext))

/** Resolves once every reopen asked for so far is done. */
export const reopenSettled = () => running

let lastReopen = 0

/** Cmd-Shift-T and its menu item. The key handler and the menu can both see one press; the second within 150 ms is the
 *  same press. Does nothing while a text field or a web pane has focus, like Cmd-W. */
export function reopenTabCommand() {
  const now = Date.now()
  if (now - lastReopen < 150 || isTextEntry(document.activeElement) || isWebContent(document.activeElement)) return
  lastReopen = now
  void reopenClosedTab()
}
