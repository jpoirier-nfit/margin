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

describe('the AI\'s highlight on a rendered block', () => {
  it('is a tint with a bar on its left, in one theme colour', () => {
    const rule = /^\.markdown \[data-ai-hl\] \{.*\}$/m.exec(css)?.[0]
    expect(rule).toContain('--tint: color-mix(in srgb, var(--accent) 18%, transparent);')
    expect(rule).toContain('background-image: linear-gradient(var(--tint), var(--tint));')
    expect(rule).toContain('box-shadow: -3px 0 0 var(--accent);')
    expect(css).toContain('.markdown pre[data-ai-hl][data-since] { box-shadow: -3px 0 0 var(--accent), inset 3px 0 0 var(--mod); }')
  })

  it('has its note above the text: in room made at the top of a block, or as a table\'s caption', () => {
    expect(css).toMatch(/\[data-ai-note\]:not\(table\)::after, \.markdown table\[data-ai-note\]::before \{ content: attr\(data-ai-note\);/)
    expect(css).toMatch(/^\.markdown \[data-ai-note\] \{ padding-top: /m)
    expect(css).toMatch(/^\.markdown \[data-ai-note\]:not\(table\)::after \{ position: absolute; top: 0;/m)
    expect(css).toContain('.markdown table[data-ai-note]::before { display: table-caption; }')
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
