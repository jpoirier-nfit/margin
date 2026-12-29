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
const { getPane, handlePaneRequest, paneLoaded } = await import('../lib/paneControlStore')
const { DEFAULT_KEYBINDS } =await import('../lib/keys')
const { setKeybind } = await import('../lib/settingsStore')

const element = (path: string, rev: number) =>
  hooks.render(() => {
    const body = Body({ path, rev }) as ReactElement<unknown>
    return (body.type as (p: unknown) => ReactElement)(body.props)
  })
const draw = (path: string, rev: number) => renderToStaticMarkup(element(path, rev))

type Props = { children?: unknown; onClick: (e?: unknown) => void }
function buttonIn(node: unknown, label: string): Props | null {
  if (Array.isArray(node)) return node.map((n) => buttonIn(n, label)).find(Boolean) ?? null
  const el = node as ReactElement<Props> | null
  if (!el?.props) return null
  return el.type === 'button' && el.props.children === label ? el.props : buttonIn(el.props.children, label)
}
const button = (path: string, label: string) => buttonIn(element(path, 0), label)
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

describe('the AI\'s highlights in a Markdown file', () => {
  const PATH = '/r/ai.md'
  /** The file as the AI's split pane shows it: its text goes to the pane model, whose highlights come back. */
  const pane = (rev: number) =>
    hooks.render(() => {
      const body = Body({
        path: PATH, rev, highlights: getPane(PATH)?.highlights,
        onText: (f) => paneLoaded(PATH, f.content, f.size, f.truncated, f.binary),
      }) as ReactElement<unknown>
      return (body.type as (p: unknown) => ReactElement)(body.props)
    })
  const html = (rev: number) => renderToStaticMarkup(pane(rev))
  const load = async (text: string, rev: number) => {
    disk.text = text
    html(rev)
    await new Promise((r) => setTimeout(r, 0))
  }
  const mark = (id: string, line: number) =>
    handlePaneRequest({ id: 1, path: PATH, ops: [{ op: 'highlight', id, line, toLine: line, startCol: null, endCol: null, colour: 'red', note: null }], stopOnError: true }, () => true)

  it('stay through Source and back, and a changed file drops those whose lines are gone', async () => {
    await load('a\n\nb\n\nc', 0)
    mark('keep', 1)
    mark('gone', 5)
    expect(html(0).match(/data-ai-hl/g)).toHaveLength(2)
    buttonIn(pane(0), 'Source')!.onClick()
    expect(html(0)).toContain('data-file-lines')
    expect(html(0)).not.toContain('data-ai-hl')
    buttonIn(pane(0), 'Rendered')!.onClick()
    expect(html(0).match(/data-ai-hl/g)).toHaveLength(2)

    await load('A\n\nb', 1)
    expect(html(1).match(/data-ai-hl/g)).toHaveLength(1)
    expect(html(1)).toMatch(/<p data-line="1"[^>]*data-ai-hl="true"/)
    expect(getPane(PATH)?.notices.map((n) => n.text)).toEqual(['highlight "gone" dropped: line 5 is gone after the file reloaded (3 lines)'])
  })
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
    await show('/r/b.ts', 'one\nsame')
    expect(await reopen('/r/b.ts', 'two\nsame')).toContain('since-mark')
    await reopen('/r/other.ts', 'x')
    page.visibilityState = 'hidden'
    await reopen('/r/b.ts', 'two\nsame')
    page.visibilityState = 'visible'
    expect(await reopen('/r/b.ts', 'two\nsame')).toContain('since-mark')
    expect(await show('/r/b.ts', 'two\nsame', 1)).toContain('since-mark')
  })

  it('adds a later change to marks not yet cleared', async () => {
    await show('/r/h.ts', 'one\ntwo\nthree\nfour')
    await reopen('/r/h.ts', 'ONE\ntwo\nthree\nfour')
    const html = await reopen('/r/h.ts', 'ONE\ntwo\nTHREE\nfour')
    expect(html).toContain('+2')
    expect(html.match(/since-mark/g)).toHaveLength(2)
  })

  it('marks a file rewritten while it is open', async () => {
    await show('/r/p.ts', 'one\ntwo\nthree')
    expect(await show('/r/p.ts', 'one\nTWO\nthree', 1)).toContain('class="since-mark"')
    await reopen('/r/p.md', 'a\n\nb\n\nc')
    expect(await show('/r/p.md', 'a\n\nB\n\nc', 1)).toMatch(/<p[^>]*data-since="true"/)
  })

  it('counts the changes on a chip that goes to each in turn and then back to the first', async () => {
    await show('/r/q.ts', 'one\ntwo\nthree\nfour\nfive')
    const html = await reopen('/r/q.ts', 'ONE\ntwo\nthree\nFOUR\nfive')
    expect(html).toContain('>2 changes</button>')
    expect(html).toMatch(/data-change="1" class="since-mark".*data-change="4" class="since-mark"/)
    const went: string[] = []
    const box = { querySelector: (sel: string) => ({ scrollIntoView: () => void went.push(sel) }) }
    const click = () => button('/r/q.ts', '2 changes')!.onClick({ currentTarget: { closest: () => ({ parentElement: box }) } })
    click()
    click()
    click()
    expect(went).toEqual(['[data-change~="1"]', '[data-change~="4"]', '[data-change~="1"]'])
  })

  it('gives each change in rendered Markdown a block for the chip to go to', async () => {
    await show('/r/r.md', 'a\n\nb\n\nc\nd\ne\n\nf\n\ng\n\nh')
    // b is replaced, two lines change in one paragraph, and h is removed at the end.
    const html = await reopen('/r/r.md', 'a\n\nB\n\nC\nd\nE\n\nf\n\ng')
    expect(html).toContain('>4 changes</button>')
    expect(html).toMatch(/<p data-line="3"[^>]*data-change="3"/)
    expect(html).toMatch(/<p data-line="5"[^>]*data-change="5 7"/)
    expect(html).toMatch(/<p data-line="11"[^>]*data-change="12">g/)
  })

  it('says "Mostly new" instead of marking and counting when more than half changed', async () => {
    await show('/r/s.md', 'a\n\nb\n\nc')
    const html = await reopen('/r/s.md', 'A\n\nB\n\nc')
    expect(html).toContain('Mostly new')
    expect(html).not.toMatch(/data-since|\d changes?</)
    button('/r/s.md', 'Seen')!.onClick()
    expect(draw('/r/s.md', 0)).not.toContain('Mostly new')
    await show('/r/t.ts', 'a\nb')
    expect(await reopen('/r/t.ts', 'A\nb')).not.toContain('Mostly new')
    expect(await reopen('/r/t.ts', 'A\nB')).not.toContain('since-mark')
  })

  it('has no chip on a table, which has no marks to go to', async () => {
    await show('/r/u.csv', 'a,b\n1,2\n3,4')
    const html = await reopen('/r/u.csv', 'a,b\n1,2\n3,5')
    expect(html).toContain('+1')
    expect(html).not.toContain('since-chip')
  })

  it('looks normal after the Seen button, then marks only what changes next', async () => {
    await show('/r/i.ts', 'one\ntwo')
    await reopen('/r/i.ts', 'ONE\ntwo')
    button('/r/i.ts', 'Seen')!.onClick()
    expect(draw('/r/i.ts', 0)).not.toContain('since')
    expect(await reopen('/r/i.ts', 'ONE\ntwo')).not.toContain('since')
    expect(await reopen('/r/i.ts', 'ONE\nTWO')).toContain('+1')
  })

  it('clears the marks of the selected file with Space, and only then takes the key', async () => {
    await show('/r/j.ts', 'one\nsame')
    expect(space()).toBe(false)
    await reopen('/r/j.ts', 'two\nsame')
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
    expect(await reopen('/r/j.ts', 'two\nsame')).not.toContain('since')
  })

  it('clears the marks with the key set in Settings, and then no longer with Space', async () => {
    await show('/r/v.ts', 'one\nsame')
    await reopen('/r/v.ts', 'two\nsame')
    app.selected = '/r/v.ts'
    expect(setKeybind('clearMarks', { key: 'j' })).toBeNull()
    try {
      expect(draw('/r/v.ts', 0)).toContain('title="Clear the marks (J)"')
      expect(space()).toBe(false)
      expect(draw('/r/v.ts', 0)).toContain('since-mark')
      expect(space({ key: 'j' })).toBe(true)
      expect(draw('/r/v.ts', 0)).not.toContain('since')
    } finally {
      setKeybind('clearMarks', DEFAULT_KEYBINDS.clearMarks)
    }
  })

  it('shows removed text on hover of a small indicator, for removed and for replaced lines', async () => {
    await show('/r/c.ts', 'one\ntwo\nthree\nfour')
    const html = await reopen('/r/c.ts', 'one\nthree\nFOUR')
    expect(html).toContain('<span data-change="2" class="since-cut" style="top:calc(8px + 1 * 1.5em)" title="Removed:\ntwo"></span>')
    expect(html).toContain('<span data-change="3" class="since-cut" style="top:calc(8px + 2 * 1.5em)" title="Removed:\nfour"></span>')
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
