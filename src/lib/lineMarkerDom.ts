import type { Element, Root } from 'hast'
import { changeLines, removedTitle, type Cut, type LookChanges } from './lastLook'
import { setLineMarker, type LineMarker } from './lineMarker'

const BLOCK = /^(p|h[1-6]|li|pre|tr|hr)$/

export const textOf = (node: Element): string =>
  node.children.map((c) => (c.type === 'text' ? c.value : c.type === 'element' ? textOf(c) : '')).join('')

/**
 * A rehype plugin that writes the file lines each block came from as `data-line` (the line its text starts on) and
 * `data-line-end`. A fenced code block's text starts on the line after its fence; `data-block` has its lines with the
 * fences, and a whole table's lines.
 */
export function rehypeSourceLines() {
  return (tree: Root, file: { toString(): string }) => {
    const source = String(file)
    const visit = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue
        const at = child.position
        const whole = at && `${at.start.line} ${at.end.line}`
        if (at && BLOCK.test(child.tagName)) {
          let start = at.start.line
          let end = at.end.line
          const fenced = child.tagName === 'pre' && /[`~]/.test(source.charAt(at.start.offset ?? -1))
          if (fenced) {
            const lines = textOf(child).split('\n').length - 1
            end = start + lines
            if (lines > 0) start += 1
          }
          child.properties = { ...child.properties, dataLine: start, dataLineEnd: end, ...(fenced && { dataBlock: whole }) }
        } else if (whole && child.tagName === 'table') child.properties = { ...child.properties, dataBlock: whole }
        visit(child)
      }
    }
    visit(tree)
  }
}

/** The innermost block that holds `line`, else the first one after it. A rule (`hr`) can hold nothing. */
function blockAt(node: Root | Element, line: number): Element | null {
  for (const child of node.children) {
    if (child.type !== 'element' || child.tagName === 'hr') continue
    const { dataLine: start, dataLineEnd: end } = child.properties
    const inner = blockAt(child, line)
    if (typeof start !== 'number' || typeof end !== 'number') {
      if (inner) return inner
    } else if (end >= line) return inner && Number(inner.properties.dataLine) <= line ? inner : child
  }
  return null
}

/** The last innermost block. */
function lastBlock(node: Root | Element): Element | null {
  for (const child of [...node.children].reverse()) {
    if (child.type !== 'element' || child.tagName === 'hr') continue
    const inner = lastBlock(child)
    if (inner) return inner
    if (typeof child.properties.dataLine === 'number') return child
  }
  return null
}

/** Puts the removed-text indicators into the blocks where the text was. A table row takes them in a cell. */
function addCuts(tree: Root, cuts: readonly Cut[]) {
  const cellOf = (block: Element, last: boolean) => {
    if (block.tagName !== 'tr') return block
    const cells = block.children.filter((c) => c.type === 'element')
    return cells[last ? cells.length - 1 : 0] ?? block
  }
  // All places first and then in reverse, so indicators sharing a block keep the order of their lines.
  const placed = cuts.map((cut) => ({ cut, before: blockAt(tree, cut.line) }))
  const end = lastBlock(tree)
  const mark = (cut: Cut): Element => ({ type: 'element', tagName: 'span', properties: { className: ['since-cut'], title: removedTitle(cut) }, children: [] })
  for (const { cut, before } of placed.reverse()) {
    if (before) cellOf(before, false).children.unshift(mark(cut))
    else if (end) cellOf(end, true).children.push(mark(cut))
    else tree.children.push(mark(cut))
  }
}

export const isCutMark = (node: Element) => Array.isArray(node.properties.className) && node.properties.className.includes('since-cut')

/** A rehype plugin, run after `rehypeSourceLines`, that writes `data-since` on the innermost blocks holding a line
 *  changed since the owner marked the file seen, and adds an indicator where text was removed. `data-change` lists the
 *  first lines of the changes that start in a block, for the "N changes" chip. */
export function rehypeSince({ ranges, cuts }: Pick<LookChanges, 'ranges' | 'cuts'>) {
  return (tree: Root) => {
    const visit = (node: Root | Element): boolean => {
      let marked = false
      for (const child of node.children) {
        if (child.type !== 'element') continue
        const { dataLine: start, dataLineEnd: end } = child.properties
        let inside = visit(child)
        if (!inside && typeof start === 'number' && typeof end === 'number' && ranges.some((r) => r.start <= end && start <= r.end)) {
          child.properties = { ...child.properties, dataSince: 'true' }
          inside = true
        }
        marked ||= inside
      }
      return marked
    }
    visit(tree)
    for (const line of changeLines({ ranges, cuts })) {
      const block = blockAt(tree, line) ?? lastBlock(tree)
      if (!block) continue
      const { dataChange } = block.properties
      block.properties = { ...block.properties, dataChange: dataChange ? `${dataChange} ${line}` : `${line}` }
    }
    addCuts(tree, cuts)
  }
}

/** Scrolls the change that starts at `line` into view in the preview `box`, whichever box around it scrolls. */
export function showChange(box: ParentNode, line: number) {
  box.querySelector(`[data-change~="${line}"]`)?.scrollIntoView({ block: 'start', inline: 'nearest' })
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))

/** The line under `y` in a source view whose first line starts at `top`. */
export const lineAtY = (y: number, top: number, lineHeight: number, lines: number) =>
  clamp(Math.floor((y - top) / lineHeight) + 1, 1, lines)

/** The file line at a place in a rendered block, from the block's text before it: soft line breaks stay in the text. */
export function lineInBlock(data: Record<string, string | undefined>, before: string): number | null {
  const start = Number(data.line)
  if (!Number.isInteger(start) || start < 1) return null
  return clamp(start + before.split('\n').length - 1, start, Math.max(start, Number(data.lineEnd) || start))
}

/** Things in a preview that do something of their own when clicked. */
const INTERACTIVE = 'a, button, input, textarea, select, summary, audio, video'

function sourceLine(code: HTMLElement, y: number): number | null {
  const src = code.querySelector<HTMLElement>('pre.src[data-file-lines]')
  if (!src) return null
  const style = getComputedStyle(src)
  const lines = (src.textContent ?? '').split('\n').length
  return lineAtY(y, src.getBoundingClientRect().top + (parseFloat(style.paddingTop) || 0), parseFloat(style.lineHeight) || 18, lines)
}

function renderedLine(clicked: HTMLElement, x: number, y: number, doc: Document): number | null {
  const caret = doc.caretRangeFromPoint?.(x, y)
  const node = caret?.startContainer
  if (!caret || !node || !clicked.contains(node)) return lineInBlock(clicked.dataset, '')
  // A click beside a list item's text lands on the item while the caret is in a block inside it.
  const el = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement
  const block = el?.closest<HTMLElement>('[data-line]') ?? clicked
  const head = doc.createRange()
  head.setStart(block, 0)
  head.setEnd(node, caret.startOffset)
  return lineInBlock(block.dataset, head.toString())
}

/** The line a plain click lands on, in rendered Markdown or a view of the file's own text. Null for a click that ends a
 *  text selection, has a modifier key, hits a link or control, or lands anywhere else. */
export function markerFromClick(e: MouseEvent, doc: Document = document): LineMarker | null {
  if (e.button !== 0 || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null
  const target = e.target as HTMLElement | null
  if (typeof target?.closest !== 'function' || target.closest(INTERACTIVE)) return null
  const path = target.closest<HTMLElement>('[data-sel-path]')?.dataset.selPath
  if (!path) return null
  const sel = doc.getSelection()
  if (sel && !sel.isCollapsed) return null
  const code = target.closest<HTMLElement>('.code')
  const block = code ? null : target.closest<HTMLElement>('[data-line]')
  const line = code ? sourceLine(code, e.clientY) : block ? renderedLine(block, e.clientX, e.clientY, doc) : null
  return line === null ? null : { path, line }
}

/** Moves the marker to each line the owner clicks. It never touches the text selection. Returns the cleanup. */
export function trackLineMarker(): () => void {
  const onClick = (e: MouseEvent) => {
    const hit = markerFromClick(e)
    if (hit) setLineMarker(hit)
  }
  document.addEventListener('click', onClick)
  return () => document.removeEventListener('click', onClick)
}

/** Where file line `line` is drawn in the rendered Markdown `box`, relative to it; a long line covers all its rows. */
export function renderedLineBox(box: HTMLElement, line: number): { top: number; left: number; height: number } | null {
  // The last match is the innermost: a nested block comes after the one around it.
  const block = Array.from(box.querySelectorAll<HTMLElement>('[data-line]'))
    .filter((b) => Number(b.dataset.line) <= line && line <= Number(b.dataset.lineEnd))
    .pop()
  if (!block) return null
  const range = document.createRange()
  range.selectNodeContents(block)
  let skip = line - Number(block.dataset.line)
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null, done = false; node && !done; node = walker.nextNode() as Text | null) {
    for (let i = node.data.indexOf('\n'); i !== -1; i = node.data.indexOf('\n', i + 1)) {
      if (skip === 0) {
        range.setEnd(node, i + 1)
        done = true
        break
      }
      if (--skip === 0) range.setStart(node, i + 1)
    }
  }
  const text = range.getBoundingClientRect()
  const at = text.height > 0 ? text : block.getBoundingClientRect()
  let outer: HTMLElement = block
  while (outer.parentElement && outer.parentElement !== box) outer = outer.parentElement
  const origin = box.getBoundingClientRect()
  return { top: at.top - origin.top, left: outer.getBoundingClientRect().left - origin.left - 12, height: at.height }
}
