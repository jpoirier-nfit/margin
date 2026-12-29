import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({
  api: {
    assetUrl: (p: string) => `asset://${p}`,
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

// There is no layout engine here, so these check the rules in styles.css that the one-row header rests on.
// @ts-expect-error type error without @types/node package
const { readFileSync } = await import('node:fs')
const css = (readFileSync(new URL('../styles.css', import.meta.url), 'utf8') as string).replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of every rule for exactly `selector`, later ones winning. */
function rule(selector: string): Record<string, string> {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector)
  return Object.fromEntries(found.flatMap((m) => m[2].split(';')).filter((d) => d.trim()).map((d) => {
    const at = d.indexOf(':')
    return [d.slice(0, at).trim(), d.slice(at + 1).trim()]
  }))
}

/** What the header hides in a pane at most `width` wide. */
const hiddenAt = (width: number) =>
  [...css.matchAll(/@container pane-head \(max-width: (\d+)px\) \{\s*([^{}]+?)\s*\{ display: none; \}\s*\}/g)]
    .filter((m) => width <= Number(m[1]))
    .flatMap((m) => m[2].split(',').map((s) => s.trim()))

describe('the header of a narrow pane', () => {
  it('keeps one row, its title giving way, and never overflows sideways', () => {
    expect(rule('.viewer-head')['flex-wrap'] ?? 'nowrap').toBe('nowrap')
    expect(rule('.viewer-head').overflow).toBe('hidden')
    expect(rule('.viewer-head .viewer-title')['min-width'] ?? rule('.viewer-title')['min-width']).toBe('0')
  })

  it('drops the least needed controls first, and nothing in a wide pane', () => {
    expect(hiddenAt(700)).toEqual([])
    expect(hiddenAt(600)).toEqual(['.viewer-head .head-size', '.viewer-head .head-reveal'])
    expect(hiddenAt(320)).toEqual(expect.arrayContaining(['.viewer-head .head-copy', '.viewer-head .zoom-controls.text']))
  })

  it('puts the name and the full path side by side on one line', async () => {
    expect(rule('.viewer-title')['flex-direction'] ?? 'row').toBe('row')
    expect(rule('.viewer-title')['flex-wrap'] ?? 'nowrap').toBe('nowrap')
    expect(rule('.preview-path').flex).toBe('1 1 0')
    expect(rule('.viewer-title .viewer-name')['min-width']).toBe('0')
    const store = await import('../lib/store')
    const { ViewerPane } = await import('./ViewerPane')
    await store.setRoot('/r')
    store.openFile('/r/docs/a.md', true)
    const html = renderToStaticMarkup(<ViewerPane />)
    const title = html.slice(html.indexOf('class="viewer-title"'), html.indexOf('head-size'))
    expect(title).toContain('<strong>a.md</strong>')
    expect(title).toContain('title="/r/docs/a.md"')
  })

  it("a web pane's name, address and buttons share one row under its tab", () => {
    expect(rule('.web-tools')['margin-top'] ?? '0').toBe('0')
    expect(rule('.web-url').flex).toBe('1 1 0')
    expect(rule('.web-url')['min-width']).toBe('0')
  })

  it('marks the controls those rules name, and leaves Pin and Edit note alone', async () => {
    const store = await import('../lib/store')
    const { ViewerPane } = await import('./ViewerPane')
    await store.setRoot('/r')
    store.openFile('/r/a.md', true)
    const html = renderToStaticMarkup(<ViewerPane />)
    for (const c of ['head-size', 'head-reveal', 'head-copy', 'zoom-controls text']) expect(html).toContain(c)
    expect(html).toContain('<button>Pin</button>')
    expect(html).toContain('<button class="">Edit note</button>')
  })
})
