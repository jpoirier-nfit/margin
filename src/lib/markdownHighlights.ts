import type { Element, Root } from 'hast'
import type { Highlight } from './paneControl'

/** The blocks a highlight marks. A table is marked whole, so its rows are not listed. */
const MARKED = /^(p|h[1-6]|li|pre|table)$/

interface Span {
  node: Element
  start: number
  end: number
}

/** The file lines of a block, from what `rehypeSourceLines` wrote: `data-block` (a fenced code block with its fences, a
 *  whole table), else `data-line` to `data-line-end`. */
export function blockLines(block: unknown, line: unknown, lineEnd: unknown): [number, number] | null {
  const [start, end] = typeof block === 'string' ? block.split(' ').map(Number) : [Number(line), Number(lineEnd)]
  return start >= 1 && end >= start ? [start, end] : null
}

/** Whether `spans`, in file order, hold every line from `from` to `to`. */
function covers(spans: readonly Span[], from: number, to: number): boolean {
  let next = from
  for (const s of spans) if (s.start <= next) next = Math.max(next, s.end + 1)
  return next > to
}

/**
 * The blocks under `node` that lines `from` to `to` touch, none inside another. A list item stands for its own
 * paragraphs and headings; a nested item, code block or table is marked alone when it holds all the lines that fall in
 * the item. `inItem` says `node` is a list item.
 */
function touched(node: Root | Element, from: number, to: number, inItem = false): Span[] {
  const out: Span[] = []
  for (const child of node.children) {
    if (child.type !== 'element' || (inItem && /^(p|h[1-6])$/.test(child.tagName))) continue
    const { dataBlock, dataLine, dataLineEnd } = child.properties
    const lines = MARKED.test(child.tagName) ? blockLines(dataBlock, dataLine, dataLineEnd) : null
    if (!lines) {
      out.push(...touched(child, from, to))
      continue
    }
    const [start, end] = lines
    if (end < from || start > to) continue
    const inner = child.tagName === 'li' ? touched(child, from, to, true) : []
    if (inner.length && covers(inner, Math.max(from, start), Math.min(to, end))) out.push(...inner)
    else out.push({ node: child, start, end })
  }
  return out
}

/**
 * A rehype plugin, run after `rehypeSourceLines`, that marks each block a highlight touches with `data-ai-hl` and puts
 * the highlight's note on the first of them as `data-ai-note`. The colour asked for is left out: the rendered view has
 * one. styles.css draws the note from the attribute, so it is never markup and never part of the page's text.
 */
export function rehypeHighlights(highlights: readonly Highlight[]) {
  return (tree: Root) => {
    for (const h of highlights)
      touched(tree, h.line, h.toLine).forEach(({ node }, i) => {
        node.properties = { ...node.properties, dataAiHl: 'true' }
        if (i > 0 || !h.note) return
        const { dataAiNote } = node.properties
        const note = dataAiNote ? `${dataAiNote} \u00b7 ${h.note}` : h.note
        node.properties = { ...node.properties, dataAiNote: note, title: note }
      })
  }
}
