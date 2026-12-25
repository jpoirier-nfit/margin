/** Find in the previewed file: the text as drawn, its matches, and the CSS highlights that show them. The highlights
 *  never change the DOM, which React and highlight.js own. */

/** The views find can search: a file's source and rendered Markdown. The gutter's line numbers are outside `.src`. */
const SEARCHABLE = '.code > .src, .markdown'
const BLOCK = /^(P|H[1-6]|LI|UL|OL|PRE|BLOCKQUOTE|TABLE|TR|TD|TH|DIV|SECTION|HR|BR)$/
/** Matches highlighted on each side of the current one, so a one-letter query in a large file stays quick. */
export const PAINT_SPAN = 1000

export interface TextIndex {
  text: string
  /** The text nodes, and where each one starts in `text`. */
  nodes: Text[]
  starts: number[]
}

/** The text under `root`. A line break inside a rendered paragraph counts as a space; blocks are kept apart by a line
 *  break, so no match runs from one into the next. Buttons (Copy) are not part of the file. */
export function indexText(root: Node): TextIndex {
  const nodes: Text[] = []
  const starts: number[] = []
  const parts: string[] = []
  let length = 0
  const push = (s: string) => {
    parts.push(s)
    length += s.length
  }
  const visit = (node: Node, pre: boolean) => {
    if (node.nodeType === 3) {
      const { data } = node as Text
      nodes.push(node as Text)
      starts.push(length)
      push(data.replace(pre ? /[^\S\n]/g : /\s/g, ' '))
      return
    }
    if (node.nodeName === 'BUTTON') return
    const block = BLOCK.test(node.nodeName)
    if (block) push('\n')
    node.childNodes.forEach((c) => visit(c, pre || node.nodeName === 'PRE'))
    if (block) push('\n')
  }
  visit(root, false)
  return { text: parts.join(''), nodes, starts }
}

/** Where each match of `query` starts, ignoring case. The query is plain text; every match is as long as it is. */
export function findMatches(text: string, query: string): number[] {
  if (!query) return []
  const plain = query.replace(/\s/g, ' ').replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  const found: number[] = []
  for (const m of text.matchAll(new RegExp(plain, 'giu'))) found.push(m.index)
  return found
}

/** The text node and offset at `at`; an `end` offset stays in the node its last character is in. */
function place({ nodes, starts }: TextIndex, at: number, end: boolean): [Text, number] {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (end ? starts[mid] < at : starts[mid] <= at) lo = mid
    else hi = mid - 1
  }
  return [nodes[lo], at - starts[lo]]
}

export function matchRange(index: TextIndex, start: number, length: number): Range {
  const range = document.createRange()
  range.setStart(...place(index, start, false))
  range.setEnd(...place(index, start + length, true))
  return range
}

/** Draws the matches with the CSS Custom Highlight API (WebKit 17.2 or later; older ones count and jump only). */
export function paintMatches(ranges: Range[], current: Range | null) {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return
  CSS.highlights.delete('find-match')
  CSS.highlights.delete('find-current')
  if (ranges.length) CSS.highlights.set('find-match', new Highlight(...ranges))
  if (!current) return
  const top = new Highlight(current)
  top.priority = 1
  CSS.highlights.set('find-current', top)
}

/** Scrolls `range` into view in `body` and in any box inside it that scrolls (a wide code block). A match already in
 *  view does not move; the top 48px count as out of view, because the find box covers part of them. */
export function revealRange(range: Range, body: HTMLElement) {
  for (let el = range.startContainer.parentElement; el; el = el === body ? null : el.parentElement) {
    const box = el.getBoundingClientRect()
    const at = range.getBoundingClientRect()
    const cover = el === body ? 48 : 0
    if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight && (at.top < box.top + cover || at.bottom > box.top + el.clientHeight))
      el.scrollTop += at.top - box.top - el.clientHeight / 3
    if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth && (at.left < box.left || at.right > box.left + el.clientWidth))
      el.scrollLeft += at.left - box.left - el.clientWidth / 3
  }
}

export interface FindState {
  /** False when the view shown is not one find can search. */
  supported: boolean
  count: number
  /** The current match, from 0; -1 when there is none. */
  current: number
}

/** One find session over the preview `body`. `refresh` searches again after the view changed, without scrolling. */
export function createFinder(body: HTMLElement, onChange: (s: FindState) => void, draw = { paint: paintMatches, reveal: revealRange }) {
  let query = ''
  let index: TextIndex | null = null
  let found: number[] = []
  let current = -1

  const show = (reveal: boolean) => {
    const from = Math.max(0, current - PAINT_SPAN)
    const ranges = index ? found.slice(from, current + PAINT_SPAN + 1).map((at) => matchRange(index!, at, query.length)) : []
    const now = ranges[current - from] ?? null
    draw.paint(ranges, now)
    if (reveal && now) draw.reveal(now, body)
    onChange({ supported: index !== null, count: found.length, current })
  }
  const read = () => {
    const root = body.querySelector(SEARCHABLE)
    index = root && indexText(root)
  }
  const match = () => {
    found = index ? findMatches(index.text, query) : []
  }
  read()
  return {
    search(q: string) {
      query = q
      match()
      current = found.length ? 0 : -1
      show(true)
    },
    step(dir: 1 | -1) {
      if (!found.length) return
      current = (current + dir + found.length) % found.length
      show(true)
    },
    refresh() {
      read()
      match()
      current = Math.min(Math.max(current, 0), found.length - 1)
      show(false)
    },
    clear: () => draw.paint([], null),
  }
}
