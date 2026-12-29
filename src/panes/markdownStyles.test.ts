import { describe, expect, it } from 'vitest'

// Vitest blanks CSS imports, so this reads the file. It checks the rules, not a layout.
// @ts-expect-error type error without @types/node package
const { readFileSync } = await import('node:fs')
const css: string = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')

describe('the marks on changed text', () => {
  it('are thin bars in the theme\'s own colour', () => {
    for (const rule of [/^\.since-mark \{.*\}$/m, /^\.markdown :is\([^)]*\)\[data-since\]::before \{.*\}$/m]) {
      const found = rule.exec(css)?.[0]
      expect(found).toContain('width: 3px;')
      expect(found).toContain('background: var(--mod);')
    }
    expect(css).toContain('.markdown pre[data-since], .markdown tr[data-since] > :first-child { box-shadow: inset 3px 0 0 var(--mod); }')
  })
})

describe('the gap above the first element of rendered Markdown', () => {
  it('has half the 16px of padding it had, with the sides and bottom as they were', () => {
    expect(css).toContain('.markdown { padding: 8px 24px 32px; }')
  })

  // The usual top margins: the browser's, and the 12px `.markdown blockquote` sets.
  it.each([['h1', 0.67, 'em'], ['h2', 0.83, 'em'], ['h4', 1.33, 'em'], ['h5', 1.67, 'em'], ['h6', 2.33, 'em'], ['hr', 0.5, 'em'], ['blockquote', 12, 'px']])(
    'halves the top margin of a first %s', (tag, usual, unit) => {
      const rule = new RegExp(`\\.markdown > ${tag}:first-child \\{ margin-top: ([\\d.]+)${unit}; \\}`).exec(css)
      expect(Number(rule?.[1])).toBeCloseTo(usual / 2, 5)
    },
  )

  it('halves the 1em of a first paragraph, list, h3 or code block', () => {
    expect(css).toMatch(/\.markdown > :is\(p, ul, ol, h3\):first-child, \.markdown > \.code-block:first-child > pre,\n[^{]*> li:first-child > p:first-child \{ margin-top: \.5em; \}/)
  })
})
