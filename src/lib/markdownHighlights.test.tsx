import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }))

import { MarkdownView } from '../panes/MarkdownView'
import type { Highlight } from './paneControl'

const hl = (line: number, toLine = line, more: Partial<Highlight> = {}): Highlight => ({ id: `h${line}`, line, toLine, startCol: null, endCol: null, colour: 'yellow', note: null, ...more })
const render = (text: string, ...highlights: Highlight[]) => renderToStaticMarkup(<MarkdownView text={text} path="/r/a.md" root="/r" lineMarks highlights={highlights} />)
/** The marked blocks: each one's tag and the lines it came from. */
const marked = (text: string, ...highlights: Highlight[]) =>
  [...render(text, ...highlights).matchAll(/<(\w+)([^>]*) data-ai-hl="true"/g)].map(([, tag, attrs]) => {
    const line = /data-block="(\d+) (\d+)"/.exec(attrs) ?? /data-line="(\d+)" data-line-end="(\d+)"/.exec(attrs)
    return `${tag} ${line?.[1]}-${line?.[2]}`
  })

const DOC = [
  '# Title', '', 'one', 'two', 'three', '', '- a', '- b', '  more b', '', '| h |', '| - |', '| c |', '| d |', '', '```js', 'x', 'y', '```', '', '---', '', 'end',
].join('\n')

describe('a highlight on rendered Markdown', () => {
  it.each([
    ['a heading', 1, 'h1 1-1'],
    ['the whole paragraph for one of its lines', 4, 'p 3-5'],
    ['one list item', 8, 'li 8-9'],
    ['the whole table for its head', 11, 'table 11-14'],
    ['the whole table for one row', 13, 'table 11-14'],
    ['a code block', 17, 'pre 16-19'],
    ['a code block for its fence', 19, 'pre 16-19'],
  ])('marks %s', (_what, line, block) => {
    expect(marked(DOC, hl(line))).toEqual([block])
  })

  it('marks every block a range touches, and nothing for a line no block holds', () => {
    expect(marked(DOC, hl(5, 13))).toEqual(['p 3-5', 'li 7-7', 'li 8-9', 'table 11-14'])
    for (const line of [2, 21]) expect(marked(DOC, hl(line))).toEqual([])
  })

  it('marks a loose or nested list by item, and a code block or table in an item by itself', () => {
    expect(marked('- a\n\n  more\n\n- b', hl(3))).toEqual(['li 1-3'])
    const nested = '- a\n  - b\n  - c\n- d'
    expect(marked(nested, hl(2))).toEqual(['li 2-2'])
    expect(marked(nested, hl(1))).toEqual(['li 1-3'])
    expect(marked(nested, hl(1, 2))).toEqual(['li 1-3'])
    expect(marked('- a\n\n  ```\n  x\n  ```', hl(4))).toEqual(['pre 3-5'])
    expect(marked('> q\n> r', hl(2))).toEqual(['p 1-2'])
  })

  it('looks the same whatever colour or part of the line was asked for', () => {
    const plain = render(DOC, hl(4))
    expect(plain).toContain('data-ai-hl="true"')
    for (const more of [{ colour: 'red' }, { colour: 'green' }, { startCol: 1, endCol: 2 }] as const) expect(render(DOC, hl(4, 4, more))).toBe(plain)
  })

  it('puts the note on the first block only, joins notes that share one, and never makes it markup or text', () => {
    const html = render(DOC, hl(5, 8, { note: '<b>look</b>' }), hl(3, 3, { note: 'and here' }))
    expect(html.match(/data-ai-note=/g)).toHaveLength(1)
    expect(html).toMatch(/<p data-line="3"[^>]*data-ai-note="&lt;b&gt;look&lt;\/b&gt; · and here"/)
    expect(html.replace(/<[^>]*>/g, '')).not.toContain('look')
  })

  it('leaves the page as it was once no highlight is left', () => {
    expect(render(DOC)).not.toContain('data-ai')
  })
})
