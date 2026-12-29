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
const app = vi.hoisted(() => ({ jumpTo: null, anchorTo: null, root: '/r', selected: null as string | null }))
vi.mock('../lib/store', async (orig) => ({ ...(await orig<object>()), useApp: () => app }))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
const page = vi.hoisted(() => ({ visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} }))
const keys = vi.hoisted(() => new Set<(e: unknown) => void>())
/** A focused element, as far as the key handler looks at one. */
const El = vi.hoisted(() => class {
  isContentEditable = false
  dataset = {}
  constructor(readonly tagName: string) {}
  closest(sel: string) {
    return sel.split(', ').includes(this.tagName.toLowerCase()) ? this : null
  }
})
vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('document', page)
  vi.stubGlobal('HTMLElement', El)
  vi.stubGlobal('window', {
    addEventListener: (type: string, f: (e: unknown) => void) => void (type === 'keydown' && keys.add(f)),
    removeEventListener: (_: string, f: (e: unknown) => void) => void keys.delete(f),
  })
})

const { Body } = await import('./ViewerPane')
const { lookOf, recordOwnSave, setSeen } = await import('../lib/lastLook')

const element = (path: string, rev: number) =>
  hooks.render(() => {
    const body = Body({ path, rev }) as ReactElement<unknown>
    return (body.type as (p: unknown) => ReactElement)(body.props)
  })
const draw = (path: string, rev: number) => renderToStaticMarkup(element(path, rev))

type Props = { children?: unknown; onClick: () => void }
function seenButton(path: string): Props | null {
  const find = (node: unknown): Props | null => {
    if (Array.isArray(node)) return node.map(find).find(Boolean) ?? null
    const el = node as ReactElement<Props> | null
    if (!el?.props) return null
    return el.type === 'button' && el.props.children === 'Seen' ? el.props : find(el.props.children)
  }
  return find(element(path, 0))
}
/** Presses Space; true when a handler took the key. */
function space(more: object = {}) {
  const e = {
    key: ' ', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false, target: null, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true }, ...more,
  }
  for (const f of [...keys]) f(e)
  return e.defaultPrevented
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
  app.selected = null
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

  it('keeps the marks through switching files, focus loss and reopening', async () => {
    await show('/r/b.ts', 'one')
    expect(await reopen('/r/b.ts', 'two')).toContain('since-mark')
    await reopen('/r/other.ts', 'x')
    page.visibilityState = 'hidden'
    await reopen('/r/b.ts', 'two')
    page.visibilityState = 'visible'
    expect(await reopen('/r/b.ts', 'two')).toContain('since-mark')
    expect(await show('/r/b.ts', 'two', 1)).toContain('since-mark')
  })

  it('adds a later change to marks not yet cleared', async () => {
    await show('/r/h.ts', 'one\ntwo\nthree')
    await reopen('/r/h.ts', 'ONE\ntwo\nthree')
    const html = await reopen('/r/h.ts', 'ONE\ntwo\nTHREE')
    expect(html).toContain('+2')
    expect(html.match(/since-mark/g)).toHaveLength(2)
  })

  it('looks normal after the Seen button, then marks only what changes next', async () => {
    await show('/r/i.ts', 'one\ntwo')
    await reopen('/r/i.ts', 'ONE\ntwo')
    seenButton('/r/i.ts')!.onClick()
    expect(draw('/r/i.ts', 0)).not.toContain('since')
    expect(await reopen('/r/i.ts', 'ONE\ntwo')).not.toContain('since')
    expect(await reopen('/r/i.ts', 'ONE\nTWO')).toContain('+1')
  })

  it('clears the marks of the selected file with Space, and only then takes the key', async () => {
    await show('/r/j.ts', 'one')
    expect(space()).toBe(false)
    await reopen('/r/j.ts', 'two')
    app.selected = '/r/else.ts'
    draw('/r/j.ts', 0)
    expect(space()).toBe(false)
    app.selected = '/r/j.ts'
    draw('/r/j.ts', 0)
    expect(space({ shiftKey: true })).toBe(false)
    expect(space({ target: new El('BUTTON') })).toBe(false)
    expect(space({ target: new El('INPUT') })).toBe(false)
    expect(draw('/r/j.ts', 0)).toContain('since-mark')
    expect(space()).toBe(true)
    expect(draw('/r/j.ts', 0)).not.toContain('since')
    expect(await reopen('/r/j.ts', 'two')).not.toContain('since')
  })

  it('shows removed text on hover of a small indicator, for removed and for replaced lines', async () => {
    await show('/r/c.ts', 'one\ntwo\nthree\nfour')
    const html = await reopen('/r/c.ts', 'one\nthree\nFOUR')
    expect(html).toContain('<span class="since-cut" style="top:calc(8px + 1 * 1.5em)" title="Removed:\ntwo"></span>')
    expect(html).toContain('<span class="since-cut" style="top:calc(8px + 2 * 1.5em)" title="Removed:\nfour"></span>')
  })

  it('keeps the marks over a restart, and knows again the text of lines still in the file', async () => {
    // As a restart leaves it: the hashes, without the text.
    const old = lookOf('one\ntwo\nthree')!
    setSeen('/r/o.ts', { hashes: old.hashes, text: [null, null, null] })
    expect(await reopen('/r/o.ts', 'zero\ntwo\nthree')).toContain('title="1 line removed. Their text is not kept after Margin closes."')
    const html = await reopen('/r/o.ts', 'zero\ntwo')
    expect(html).toContain('since-mark')
    expect(html).toContain('title="Removed:\nthree"')
  })

  it('shows the indicator in rendered Markdown too, also at the end, in a table and in an emptied file', async () => {
    await show('/r/k.md', 'a\n\ngone\n\nb\n\nlast')
    const html = await reopen('/r/k.md', 'a\n\nb')
    expect(html).toMatch(/<p[^>]*><span class="since-cut" title="Removed:\ngone\n"><\/span>b/)
    expect(html).toMatch(/b<span class="since-cut" title="Removed:\n\nlast"><\/span><\/p>/)
    await show('/r/l.md', '|h|\n|-|\n|x|\n|y|')
    expect(await reopen('/r/l.md', '|h|\n|-|\n|y|')).toMatch(/<td><span class="since-cut" title="Removed:\n\|x\|"><\/span>y/)
    await show('/r/m.md', 'all')
    expect(await reopen('/r/m.md', '')).toContain('title="Removed:\nall"')
  })

  it('marks the changed block in rendered Markdown', async () => {
    await show('/r/d.md', '# T\n\nold\n\nsame')
    const html = await reopen('/r/d.md', '# T\n\nnew\n\nsame')
    expect(html).toMatch(/<p[^>]*data-since="true"[^>]*><span class="since-cut" title="Removed:\nold"><\/span>new/)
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
    recordOwnSave('/r/g.md', 'mine', 'mine, edited')
    expect(await show('/r/g.md', 'mine, edited', 1)).not.toContain('since')
    expect(await reopen('/r/g.md', 'mine, edited')).not.toContain('since')
  })

  it('keeps earlier marks when the owner edits another line of the note', async () => {
    await show('/r/n.md', 'a\n\nb\n\nc')
    await reopen('/r/n.md', 'a\n\nB\n\nc')
    recordOwnSave('/r/n.md', 'a\n\nB\n\nc', 'mine\n\nB\n\nc')
    const html = await reopen('/r/n.md', 'mine\n\nB\n\nc')
    expect(html).toMatch(/<p[^>]*data-since="true"[^>]*><span class="since-cut" title="Removed:\nb"><\/span>B/)
    expect(html.match(/data-since/g)).toHaveLength(1)
  })
})
