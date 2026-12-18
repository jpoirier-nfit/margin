import { isValidElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The preview asks the backend from effects, which a static render never runs. This stands in for React's state and
// effect hooks: state lives across renders, and an effect runs after a render whose dependencies changed.
const hooks = vi.hoisted(() => {
  let states: unknown[] = []
  let effects: { deps?: unknown[]; cleanup?: () => void }[] = []
  let pending: (() => void)[] = []
  let slot = 0
  let effectSlot = 0
  return {
    reset() {
      for (const e of effects) e.cleanup?.()
      states = []
      effects = []
      pending = []
    },
    useState(init: unknown) {
      const i = slot++
      if (!(i in states)) states[i] = typeof init === 'function' ? (init as () => unknown)() : init
      return [states[i], (v: unknown) => void (states[i] = typeof v === 'function' ? (v as (s: unknown) => unknown)(states[i]) : v)]
    },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const i = effectSlot++
      const prev = effects[i]
      if (prev && deps && prev.deps && deps.every((d, k) => Object.is(d, prev.deps![k]))) return
      pending.push(() => {
        prev?.cleanup?.()
        effects[i] = { deps, cleanup: fn() || undefined }
      })
    },
    render<T>(draw: () => T): T {
      slot = 0
      effectSlot = 0
      const out = draw()
      const run = pending
      pending = []
      for (const f of run) f()
      return out
    },
  }
})
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const fake = { useState: hooks.useState, useEffect: hooks.useEffect } as unknown as Pick<typeof react, 'useState' | 'useEffect'>
  return { ...react, ...fake, default: { ...react, ...fake } }
})

const backend = vi.hoisted(() => ({
  media: vi.fn(async (_: string): Promise<string> => '/real/a.png'),
  pdf: vi.fn(async (_: string): Promise<string> => '/real/d.pdf'),
}))
vi.mock('../lib/api', () => ({
  api: {
    assetUrl: (p: string) => `asset://localhost/${p}`,
    pdfUrl: (p: string) => `margin-pdf://localhost/${encodeURIComponent(p)}`,
    allowMedia: (p: string) => backend.media(p),
    allowPdf: (p: string) => backend.pdf(p),
    readHex: async () => '00000000  25 50 44 46 2d',
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

const { Body } = await import('./ViewerPane')
const settle = () => new Promise((r) => setTimeout(r, 0))

/** Body, with the PDF body it hands back drawn too, as markup. */
function show(path: string, rev: number) {
  const el = hooks.render(() => {
    const out = Body({ path, rev }) as ReactElement<Record<string, unknown>>
    return isValidElement(out) && typeof out.type === 'function' ? (out.type as (p: unknown) => ReactElement)(out.props) : out
  })
  return renderToStaticMarkup(el)
}

beforeEach(() => {
  hooks.reset()
  backend.media.mockReset().mockResolvedValue('/real/a.png')
  backend.pdf.mockReset().mockResolvedValue('/real/d.pdf')
})

describe('a previewed media file', () => {
  it('names the path the backend returned, not the path in the tree', async () => {
    expect(show('/r/link.png', 0)).toContain('Loading')
    await settle()
    expect(show('/r/link.png', 0)).toContain('src="asset://localhost//real/a.png?v=0"')
    expect(backend.media).toHaveBeenCalledWith('/r/link.png')
  })

  it('asks again when the file changes, so a retargeted link or a file refused while half-written shows afresh', async () => {
    backend.media.mockRejectedValueOnce('not an image, video or audio file')
    show('/r/link.png', 0)
    await settle()
    expect(show('/r/link.png', 0)).toContain('This file cannot be shown.')
    backend.media.mockResolvedValue('/real/b.png')
    show('/r/link.png', 1)
    await settle()
    expect(show('/r/link.png', 1)).toContain('src="asset://localhost//real/b.png?v=1"')
    expect(backend.media).toHaveBeenCalledTimes(2)
  })
})

describe('a previewed PDF', () => {
  it('frames the PDF the backend allowed inside the wrapper that stops its links', async () => {
    expect(show('/r/d.pdf', 2)).toContain('Loading')
    await settle()
    const html = show('/r/d.pdf', 2)
    expect(html).toMatch(/^<iframe class="pdf" srcDoc="[^"]*" title="\/r\/d.pdf"><\/iframe>$/)
    expect(html).toContain('frame-src margin-pdf://localhost;')
    expect(html).toContain('margin-pdf://localhost/%2Freal%2Fd.pdf?v=2')
  })

  it('says a refused PDF cannot be shown instead of loading forever', async () => {
    backend.pdf.mockRejectedValue('not a regular file')
    show('/r/d.pdf', 0)
    await settle()
    const html = show('/r/d.pdf', 0)
    expect(html).toContain('This PDF cannot be shown: not a regular file')
    expect(html).not.toContain('Loading')
  })
})
