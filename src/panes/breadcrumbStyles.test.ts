import { describe, expect, it } from 'vitest'

// Vitest has no layout engine, so these check the rules the row's widths come from, not the drawn widths.
// @ts-expect-error type error without @types/node package
const { readFileSync } = await import('node:fs')
const css: string = readFileSync(new URL('../styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of the one rule whose selector list is exactly `selector`. */
function rule(selector: string): Record<string, string> {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector)
  expect(found, selector).toHaveLength(1)
  return Object.fromEntries(found[0][2].split(';').filter((d) => d.trim()).map((d) => {
    const at = d.indexOf(':')
    return [d.slice(0, at).trim(), d.slice(at + 1).trim()]
  }))
}

const FOLDER = '.crumb-list li'
const FIXED = '.crumb-list li:first-child, .crumb-list li:has(.crumb-more-wrap)'
const CURRENT = '.crumb-list li:last-child'

describe('the path row widths', () => {
  it('caps no folder name, so names show in full when there is room', () => {
    for (const selector of ['.crumb-list', FOLDER, FIXED, CURRENT, '.crumb', '.crumb.current']) {
      const r = rule(selector)
      for (const prop of ['width', 'max-width', 'flex', 'flex-basis']) expect(r[prop], `${selector} ${prop}`).toBeUndefined()
    }
  })

  it('in a narrow pane shortens the folders above long before the current folder', () => {
    expect(rule('.crumb-list')['min-width']).toBe('0')
    expect(Number(rule(FOLDER)['flex-shrink'])).toBeGreaterThanOrEqual(1000)
    expect(rule(FOLDER)['min-width']).toBe('24px')
    expect(rule(FIXED)['flex-shrink']).toBe('0')
    expect(rule(CURRENT)).toEqual({ 'flex-shrink': '1', 'min-width': '0' })
    expect(rule('.crumb')).toMatchObject({ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' })
  })
})
