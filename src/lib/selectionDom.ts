import { buildSelection, noteSelection, type ViewerSelection } from './selection'

const SETTLE_MS = 100

/** The selection inside an element marked `data-sel-path` (the preview body, a split pane), with lines when it lies
 *  in a code view or the note editor. Anything else is no selection. */
function readSelection(): ViewerSelection | null {
  const active = document.activeElement
  if (active instanceof HTMLTextAreaElement) {
    const path = active.closest<HTMLElement>('[data-sel-path]')?.dataset.selPath
    const { selectionStart: start, selectionEnd: end, value } = active
    return path && start !== end ? buildSelection(path, value.slice(0, start), value.slice(start, end)) : null
  }
  const sel = document.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  const common = range.commonAncestorContainer
  const host = (common instanceof Element ? common : common.parentElement)?.closest<HTMLElement>('[data-sel-path]')
  const path = host?.dataset.selPath
  if (!host || !path) return null
  const src = host.querySelector('pre.src')
  let before: string | null = null
  if (src && src.contains(range.startContainer) && src.contains(range.endContainer)) {
    const head = document.createRange()
    head.setStart(src, 0)
    head.setEnd(range.startContainer, range.startOffset)
    before = head.toString()
  }
  return buildSelection(path, before, sel.toString())
}

/** Follows the owner's selection in the viewers and reports it to the bridge. Returns the cleanup. */
export function trackSelection(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const update = () => {
    clearTimeout(timer)
    timer = setTimeout(() => noteSelection(readSelection()), SETTLE_MS)
  }
  const events = ['selectionchange', 'mouseup', 'keyup', 'select'] as const
  events.forEach((e) => document.addEventListener(e, update))
  return () => {
    clearTimeout(timer)
    events.forEach((e) => document.removeEventListener(e, update))
  }
}
