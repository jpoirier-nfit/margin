import { type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// As in ViewerPane.effects.test.tsx: a stand-in for React's hooks, so the text body's effects run without a DOM.
const hooks = vi.hoisted(() => {
  let states: unknown[] = []
  let effects: { deps?: unknown[]; cleanup?: () => void }[] = []
  let pending: (() => void)[] = []
  let slot = 0
  let effectSlot = 0
  const useState = (init: unknown) => {
    const i = slot++
    if (!(i in states)) states[i] = typeof init === 'function' ? (init as () => unknown)() : init
    return [states[i], (v: unknown) => void (states[i] = typeof v === 'function' ? (v as (s: unknown) => unknown)(states[i]) : v)]
  }
  return {
    useState,
    useRef: (init: unknown) => useState(() => ({ current: init }))[0],
    useMemo: (fn: () => unknown) => fn(),
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const i = effectSlot++
      const prev = effects[i]
      if (prev && deps && prev.deps && deps.every((d, k) => Object.is(d, prev.deps![k]))) return
      pending.push(() => {
        prev?.cleanup?.()
        effects[i] = { deps, cleanup: fn() || undefined }
      })
    },
    /** Closes the file: every effect is cleaned up and all state is gone. */
    reset() {
      for (const e of effects) e?.cleanup?.()
      states = []
      effects = []
      pending = []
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
  const fake = { useState: hooks.useState, useEffect: hooks.useEffect, useRef: hooks.useRef, useMemo: hooks.useMemo } as unknown as Partial<typeof react>
  return { ...react, ...fake, default: { ...react, ...fake } }
})

const disk = vi.hoisted(() => ({ text: '' }))
vi.mock('../lib/api', () => ({
  api: {
    assetUrl: (p: string) => p,
    readText: async () => ({ content: disk.text, truncated: false, size: disk.text.length, binary: false, lossy: false, mtime_ms: 0 }),
  },
}))
vi.mock('../lib/store', async (orig) => ({ ...(await orig<object>()), useApp: () => ({ jumpTo: null, anchorTo: null, root: '/r' }) }))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
const page = vi.hoisted(() => ({ visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} }))
vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('document', page)
})

const { Body } = await import('./ViewerPane')
const { recordOwnSave } = await import('../lib/lastLook')

function draw(path: string, rev: number) {
  const el = hooks.render(() => {
    const body = Body({ path, rev }) as ReactElement<unknown>
    return (body.type as (p: unknown) => ReactElement)(body.props)
  })
  return renderToStaticMarkup(el)
}
/** Shows `text` as the file at `path` and returns the markup once it has loaded. */
async function show(path: string, text: string, rev = 0) {
  disk.text = text
  draw(path, rev)
  await new Promise((r) => setTimeout(r, 0))
  return draw(path, rev)
}
const reopen = (path: string, text: string) => {
  hooks.reset()
  return show(path, text)
}

beforeEach(() => {
  hooks.reset()
  page.visibilityState = 'visible'
})

describe('a file that changed since the owner last looked', () => {
  it('marks nothing the first time, then the changed lines when it is opened again', async () => {
    expect(await show('/r/a.ts', 'one\ntwo\nthree')).not.toContain('since')
    const html = await reopen('/r/a.ts', 'one\nTWO\nthree\nfour')
    expect(html).toContain('Changed since you last looked')
    expect(html).toContain('+2')
    expect(html).toContain('class="since-mark" style="top:calc(8px + 1 * 1.5em);height:calc(1 * 1.5em)"')
    expect(html).toContain('class="since-mark" style="top:calc(8px + 3 * 1.5em);height:calc(1 * 1.5em)"')
  })

  it('marks nothing once the owner has seen the change', async () => {
    await show('/r/b.ts', 'one')
    await reopen('/r/b.ts', 'two')
    expect(await reopen('/r/b.ts', 'two')).not.toContain('since')
  })

  it('shows where lines were removed', async () => {
    await show('/r/c.ts', 'one\ntwo\nthree')
    expect(await reopen('/r/c.ts', 'one\nthree')).toContain('class="since-cut" style="top:calc(8px + 1 * 1.5em)"')
  })

  it('marks the changed block in rendered Markdown', async () => {
    await show('/r/d.md', '# T\n\nold\n\nsame')
    const html = await reopen('/r/d.md', '# T\n\nnew\n\nsame')
    expect(html).toMatch(/<p[^>]*data-since="true"[^>]*>new/)
    expect(html.match(/data-since/g)).toHaveLength(1)
  })

  it('keeps marking against the opening look while the file stays open', async () => {
    await show('/r/e.ts', 'one\ntwo')
    expect(await show('/r/e.ts', 'ONE\ntwo', 1)).toContain('+1')
    expect(await show('/r/e.ts', 'ONE\nTWO', 2)).toContain('+2')
  })

  it('does not count a load behind a hidden window as a look', async () => {
    await show('/r/f.ts', 'one')
    page.visibilityState = 'hidden'
    await show('/r/f.ts', 'two', 1)
    page.visibilityState = 'visible'
    expect(await reopen('/r/f.ts', 'two')).toContain('Changed since you last looked')
  })

  it("does not mark the owner's own note edits", async () => {
    await show('/r/g.md', 'mine')
    recordOwnSave('/r/g.md', 'mine, edited')
    expect(await show('/r/g.md', 'mine, edited', 1)).not.toContain('since')
    expect(await reopen('/r/g.md', 'mine, edited')).not.toContain('since')
  })
})
