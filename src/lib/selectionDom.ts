import { buildSelection, noteSelection, type ViewerSelection } from './selection'

const SETTLE_MS = 100

/** The parts of the DOM `readSelection` uses, so it runs against a fake in tests. */
export interface SelNode {
  parentElement: SelElement | null
}
export interface SelElement extends SelNode {
  tagName: string
  dataset: Record<string, string | undefined>
  closest(selector: string): SelElement | null
  querySelector(selector: string): SelElement | null
  contains(node: SelNode): boolean
}
export interface SelTextArea extends SelElement {
  value: string
  selectionStart: number
  selectionEnd: number
}
export interface SelRange {
  commonAncestorContainer: SelNode
  startContainer: SelNode
  startOffset: number
  endContainer: SelNode
  setStart(node: SelNode, offset: number): void
  setEnd(node: SelNode, offset: number): void
  toString(): string
}
export interface SelDoc {
  activeElement: SelElement | null
  getSelection(): { isCollapsed: boolean; rangeCount: number; getRangeAt(i: number): SelRange; toString(): string } | null
  createRange(): SelRange
}

const isElement = (n: SelNode): n is SelElement => typeof (n as SelElement).closest === 'function'

/** The selection inside an element marked `data-sel-path` (the preview body, a split pane). Lines come from the note
 *  editor's textarea, or from a code view whose text is the file's own (`pre.src[data-file-lines]`); anything else has
 *  no lines, and a selection outside every `data-sel-path` element is none. */
export function readSelection(doc: SelDoc): ViewerSelection | null {
  const active = doc.activeElement
  if (active?.tagName === 'TEXTAREA') {
    const area = active as SelTextArea
    const path = area.closest('[data-sel-path]')?.dataset.selPath
    const { selectionStart: start, selectionEnd: end, value } = area
    return path && start !== end ? buildSelection(path, value.slice(0, start), value.slice(start, end)) : null
  }
  const sel = doc.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  const common = range.commonAncestorContainer
  const host = (isElement(common) ? common : common.parentElement)?.closest('[data-sel-path]')
  const path = host?.dataset.selPath
  if (!host || !path) return null
  const src = host.querySelector('pre.src[data-file-lines]')
  let before: string | null = null
  if (src && src.contains(range.startContainer) && src.contains(range.endContainer)) {
    const head = doc.createRange()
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
    timer = setTimeout(() => noteSelection(readSelection(document as unknown as SelDoc)), SETTLE_MS)
  }
  const events = ['selectionchange', 'mouseup', 'keyup', 'select'] as const
  events.forEach((e) => document.addEventListener(e, update))
  return () => {
    clearTimeout(timer)
    events.forEach((e) => document.removeEventListener(e, update))
  }
}
