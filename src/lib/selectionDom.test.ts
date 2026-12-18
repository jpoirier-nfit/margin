import { describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))

import { readSelection, type SelDoc, type SelElement, type SelNode, type SelRange } from './selectionDom'

/** A node of a fake DOM: just enough of Element for `readSelection`. */
class El implements SelElement {
  parentElement: El | null = null
  children: (El | Txt)[] = []
  dataset: Record<string, string | undefined>
  value = ''
  selectionStart = 0
  selectionEnd = 0
  constructor(public tagName: string, public cls: string[] = [], data: Record<string, string> = {}) {
    this.dataset = { ...data }
  }
  add<T extends El | Txt>(child: T): T {
    child.parentElement = this
    this.children.push(child)
    return child
  }
  private matches(selector: string): boolean {
    if (selector === '[data-sel-path]') return this.dataset.selPath !== undefined
    const pre = this.tagName === 'PRE' && this.cls.includes('src')
    if (selector === 'pre.src') return pre
    if (selector === 'pre.src[data-file-lines]') return pre && this.dataset.fileLines !== undefined
    throw new Error(`selector not faked: ${selector}`)
  }
  closest(selector: string): El | null {
    for (let e: El | null = this; e; e = e.parentElement) if (e.matches(selector)) return e
    return null
  }
  querySelector(selector: string): El | null {
    for (const c of this.children) {
      if (!(c instanceof El)) continue
      if (c.matches(selector)) return c
      const deep = c.querySelector(selector)
      if (deep) return deep
    }
    return null
  }
  contains(node: SelNode): boolean {
    for (let n: SelNode | null = node; n; n = n.parentElement) if (n === this) return true
    return false
  }
}
class Txt implements SelNode {
  parentElement: El | null = null
}

/** A document whose selection is `text` from `start` to `end`; the range from a code view's start to the selection
 *  reads as `before`. */
function doc(opts: { start: SelNode; end?: SelNode; text: string; before?: string; active?: El | null; collapsed?: boolean }): SelDoc {
  const end = opts.end ?? opts.start
  const common = (end === opts.start ? opts.start.parentElement : opts.start.parentElement?.parentElement) as SelNode
  const range: SelRange = {
    commonAncestorContainer: common, startContainer: opts.start, startOffset: 0, endContainer: end,
    setStart: () => {}, setEnd: () => {}, toString: () => opts.text,
  }
  return {
    activeElement: opts.active ?? null,
    getSelection: () => ({ isCollapsed: !!opts.collapsed, rangeCount: 1, getRangeAt: () => range, toString: () => opts.text }),
    createRange: () => ({ ...range, toString: () => opts.before ?? '' }),
  }
}

/** The preview body for `path` holding a code view; `fileLines` false is pretty-printed JSON. */
function viewer(path: string, fileLines = true) {
  const body = new El('DIV', ['viewer-body'], { selPath: path })
  const src = body.add(new El('PRE', ['src'], fileLines ? { fileLines: 'true' } : {}))
  const line = src.add(new Txt())
  const other = src.add(new Txt())
  return { body, src, line, other }
}

describe('readSelection', () => {
  it('counts lines in a code view from the text before the selection', () => {
    const v = viewer('/r/a.ts')
    const sel = readSelection(doc({ start: v.line, end: v.other, text: 'three\nfour', before: 'one\ntwo\n' }))
    expect(sel).toEqual({ path: '/r/a.ts', startLine: 3, endLine: 4, text: 'three\nfour' })
  })

  it('gives no lines where the text shown is not the file\'s own (pretty-printed JSON)', () => {
    const v = viewer('/r/a.json', false)
    expect(readSelection(doc({ start: v.line, text: '"a": 1', before: '{\n' }))).toEqual({ path: '/r/a.json', startLine: null, endLine: null, text: '"a": 1' })
  })

  it('gives no lines outside a code view, such as rendered Markdown', () => {
    const body = new El('DIV', [], { selPath: '/r/n.md' })
    const p = body.add(new El('P'))
    const t = p.add(new Txt())
    expect(readSelection(doc({ start: t, text: 'words', before: 'x\n' }))).toMatchObject({ path: '/r/n.md', startLine: null })
  })

  it('is none outside every data-sel-path element, and none when collapsed', () => {
    const toolbar = new El('DIV')
    const t = toolbar.add(new Txt())
    expect(readSelection(doc({ start: t, text: 'Recent roots' }))).toBeNull()
    const v = viewer('/r/a.ts')
    expect(readSelection(doc({ start: v.line, text: 'x', collapsed: true }))).toBeNull()
  })

  it('names the file of the pane the selection is in, not another viewer\'s', () => {
    const shell = new El('DIV')
    shell.add(viewer('/r/preview.ts').body)
    const split = shell.add(viewer('/r/split.ts').body)
    const t = (split.children[0] as El).children[0] as Txt
    expect(readSelection(doc({ start: t, text: 'x', before: '' }))?.path).toBe('/r/split.ts')
  })

  it('reads the note editor\'s textarea by its selection offsets', () => {
    const body = new El('DIV', [], { selPath: '/r/n.md' })
    const area = body.add(new El('TEXTAREA'))
    Object.assign(area, { value: 'a\nb\nc\nd', selectionStart: 2, selectionEnd: 5 })
    expect(readSelection(doc({ start: new Txt(), text: '', active: area }))).toEqual({ path: '/r/n.md', startLine: 2, endLine: 3, text: 'b\nc' })
    Object.assign(area, { selectionStart: 3, selectionEnd: 3 })
    expect(readSelection(doc({ start: new Txt(), text: '', active: area }))).toBeNull()
    const loose = new El('TEXTAREA')
    Object.assign(loose, { value: 'search', selectionStart: 0, selectionEnd: 3 })
    expect(readSelection(doc({ start: new Txt(), text: '', active: loose }))).toBeNull()
  })
})
