import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { splitMiddle } from './lib/names'
import { MiddleName } from './MiddleName'

// There is no layout engine here, so these check the rules in styles.css that the cut rests on.
// @ts-expect-error type error without @types/node package
const { readFileSync } = await import('node:fs')
const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8')
const css = read('./styles.css')

const LONG = 'quarterly-planning-notes-for-the-harbor-team-2026.md'

describe('a long tab name', () => {
  it('is cut in the middle: its start gives way and its end, with the extension, stays', () => {
    const [head, tail] = splitMiddle(LONG)
    expect(head + tail).toBe(LONG)
    expect(tail).toBe('m-2026.md')
    expect(css).toContain('.middle-head { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: pre; }')
    expect(css).toContain('.middle-tail { flex: none; white-space: pre; }')
  })

  it('leaves a short name whole and never splits a character in two', () => {
    expect(splitMiddle('notes.md')).toEqual(['notes.md', ''])
    const [head, tail] = splitMiddle('a'.repeat(20) + '\u{1F600}'.repeat(9))
    expect(head).toBe('a'.repeat(20))
    expect(tail).toBe('\u{1F600}'.repeat(9))
  })

  it('still reads as the whole name', () => {
    expect(renderToStaticMarkup(<MiddleName name={LONG} />).replace(/<[^>]+>/g, '')).toBe(LONG)
  })

  it('is used by the open-file tabs and the pinned tabs', () => {
    expect(read('./ViewerTabs.tsx')).toContain('<span className="doc-name"><MiddleName ')
    expect(read('./PinBar.tsx')).toContain('<span className="pin-name"><MiddleName ')
  })
})

describe('an opened file', () => {
  it("shows rendered Markdown at the pane's width, not in a narrower column", () => {
    expect(css).toContain('.markdown { --prose: 100%;')
  })
})
