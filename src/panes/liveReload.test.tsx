import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Stands in for React's hooks, as in ViewerPane.effects.test.tsx: state and memos live across renders, and an effect
// runs after a render whose dependencies changed.
const hooks = vi.hoisted(() => {
  type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void }
  let slots: Slot[] = []
  let pending: (() => void)[] = []
  let at = 0
  const same = (s: Slot | undefined, deps?: unknown[]) => !!s?.deps && !!deps && deps.every((d, k) => Object.is(d, s.deps![k]))
  return {
    on: false,
    reset() {
      for (const s of slots) s.cleanup?.()
      slots = []
      pending = []
    },
    useState(init: unknown) {
      const s = (slots[at++] ??= { value: typeof init === 'function' ? (init as () => unknown)() : init })
      return [s.value, (v: unknown) => void (s.value = typeof v === 'function' ? (v as (o: unknown) => unknown)(s.value) : v)]
    },
    useMemo(make: () => unknown, deps: unknown[]) {
      const i = at++
      if (!same(slots[i], deps)) slots[i] = { value: make(), deps }
      return slots[i].value
    },
    useRef(init: unknown) {
      return (slots[at++] ??= { value: { current: init } }).value
    },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const i = at++
      const prev = slots[i]
      if (same(prev, deps)) return
      pending.push(() => {
        prev?.cleanup?.()
        slots[i] = { deps, cleanup: fn() || undefined }
      })
    },
    render<T>(draw: () => T): T {
      at = 0
      this.on = true
      const out = draw()
      this.on = false
      const run = pending
      pending = []
      for (const f of run) f()
      return out
    },
  }
})
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const pick = (name: 'useState' | 'useMemo' | 'useRef' | 'useEffect') => (...args: unknown[]) =>
    ((hooks.on ? hooks[name] : react[name]) as (...a: unknown[]) => unknown)(...args)
  const fake = { useState: pick('useState'), useMemo: pick('useMemo'), useRef: pick('useRef'), useEffect: pick('useEffect') }
  return { ...react, ...fake, default: { ...react, ...fake } }
})

const disk = vi.hoisted(() => ({ mtime: 1 }))
vi.mock('../lib/api', () => ({
  api: {
    stat: async () => ({ mtime: disk.mtime, size: 10 }),
    canonicalize: async (p: string) => p,
    allowMedia: async (p: string) => p,
    assetUrl: (p: string) => `asset://localhost${p}`,
  },
}))
const app = vi.hoisted(() => ({ anchorTo: null, tick: 0, changed: [] as string[] }))
vi.mock('../lib/store', () => ({ useApp: () => app, setNoteDirty: () => undefined }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))

import type { ReactElement } from 'react'
import { LocalImage, MarkdownView } from './MarkdownView'
import { restorePlace } from './NoteEditor'

const FROM = '/r/a.md'

beforeEach(() => {
  disk.mtime = 1
  vi.useFakeTimers()
})
afterEach(() => {
  hooks.reset()
  vi.useRealTimers()
})

describe('an image in a Markdown preview', () => {
  const draw = () => renderToStaticMarkup(hooks.render(() => LocalImage({ src: 'i.png', from: FROM, root: '/r' })))

  it('loads again under a new address when it changes on disk, and shows the old picture until then', async () => {
    draw()
    await vi.advanceTimersByTimeAsync(0)
    const before = draw()
    expect(before).toMatch(/src="asset:\/\/localhost\/r\/i\.png\?v=\d+-0"/)
    disk.mtime = 2
    await vi.advanceTimersByTimeAsync(500)
    expect(draw()).toBe(before)
    await vi.advanceTimersByTimeAsync(0)
    expect(draw()).toBe(before.replace(/-0"/g, '-1"'))
  })
})

describe('the scroll position when a file reloads', () => {
  it('is safe in Markdown: new text keeps the same components, so paragraphs and images are not built again', () => {
    const components = (text: string, path = FROM) => {
      const box = hooks.render(() => MarkdownView({ text, path, root: '/r' })) as ReactElement<{ children: ReactElement<{ components: unknown }>[] }>
      return box.props.children[0].props.components
    }
    const first = components('one')
    expect(first).toBeTruthy()
    expect(components('two')).toBe(first)
    expect(components('two', '/r/b.md')).not.toBe(first)
  })

  it('is put back in the note editor after the caret', () => {
    const calls: string[] = []
    const el = {
      set scrollTop(v: number) { calls.push(`scroll ${v}`) },
      setSelectionRange: (a: number | null, b: number | null) => void calls.push(`caret ${a}-${b}`),
    }
    restorePlace(el, { top: 120, start: 3, end: 5 })
    expect(calls).toEqual(['caret 3-5', 'scroll 120'])
  })
})
