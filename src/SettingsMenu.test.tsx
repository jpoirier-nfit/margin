import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** While `direct`, a component is called as a function: its state is kept in `slots` and its effects are recorded, so a
 *  test can click, type and press Escape without a DOM. */
const hooks = vi.hoisted(() => ({ direct: false, slots: [] as unknown[], next: 0, effects: [] as (() => void | (() => void))[] }))
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => {
    if (!hooks.direct) return react.useState(init)
    const i = hooks.next++
    if (!(i in hooks.slots)) hooks.slots[i] = init
    return [hooks.slots[i], (v: unknown) => void (hooks.slots[i] = v)]
  }) as typeof react.useState
  const useEffect = ((fn: () => void, deps?: unknown[]) => (hooks.direct ? void hooks.effects.push(fn) : react.useEffect(fn, deps))) as typeof react.useEffect
  const useSyncExternalStore = ((sub, get, server) => (hooks.direct ? get() : react.useSyncExternalStore(sub, get, server ?? get))) as typeof react.useSyncExternalStore
  const all = { useState, useEffect, useSyncExternalStore }
  return { ...react, ...all, default: { ...react, ...all } }
})
vi.mock('./lib/api', () => ({ api: {} }))
vi.mock('./lib/theme', () => ({ useThemeSetting: () => 'dark', nextSetting: () => 'light', setThemeSetting: () => {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

const { SettingsList, SettingsMenu } = await import('./SettingsMenu')
const { setFileOps } = await import('./lib/settingsStore')
// @ts-expect-error type error without @types/node package
const { readFileSync } = await import('node:fs')
const css: string = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

const updates = { status: null, release: { kind: 'idle' }, mode: 'release', message: null } as never
type Props = Record<string, unknown> & { children?: unknown }
const find = (node: unknown, match: (type: unknown, p: Props) => boolean): Props[] => {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, match))
  if (typeof node !== 'object' || node === null || !('props' in node)) return []
  const el = node as { type: unknown; props: Props }
  return [...(match(el.type, el.props) ? [el.props] : []), ...find(el.props.children, match)]
}
const draw = () => {
  hooks.direct = true
  hooks.next = 0
  hooks.effects = []
  try {
    return SettingsMenu({ updates })
  } finally {
    hooks.direct = false
  }
}
const toggle = () => (find(draw(), (t, p) => t === 'button' && 'aria-expanded' in p)[0].onClick as () => void)()
const dialog = () => find(draw(), (_, p) => p.role === 'dialog')
const search = () => find(draw(), (_, p) => p['aria-label'] === 'Search settings')[0]
const query = () => find(draw(), (t) => t === SettingsList)[0].query

const list = (q: string) => renderToStaticMarkup(<SettingsList query={q} updates={updates} close={() => {}} />)
const titles = (html: string) => [...html.matchAll(/<div class="settings-title">([^<]*)<\/div>/g)].map((m) => m[1])

beforeEach(() => {
  hooks.slots = []
})

describe('the Settings box', () => {
  it('opens over the window with the search field ready to type in', () => {
    expect(dialog()).toHaveLength(0)
    toggle()
    expect(dialog()).toHaveLength(1)
    expect(search().autoFocus).toBe(true)
    expect(css).toMatch(/\.menu-list\.settings \{ position: fixed;/)
  })

  it('typing filters, and opening it again starts with nothing typed', () => {
    toggle()
    ;(search().onChange as (e: unknown) => void)({ target: { value: 'theme' } })
    expect(query()).toBe('theme')
    toggle()
    toggle()
    expect(query()).toBe('')
  })

  it('Escape closes it', () => {
    toggle()
    let onKey: ((e: { key: string }) => void) | undefined
    vi.stubGlobal('window', { addEventListener: (_: string, f: typeof onKey) => (onKey = f), removeEventListener: () => {} })
    draw()
    hooks.effects.forEach((f) => f())
    onKey!({ key: 'a' })
    expect(dialog()).toHaveLength(1)
    onKey!({ key: 'Escape' })
    expect(dialog()).toHaveLength(0)
    Reflect.deleteProperty(globalThis, 'window')
  })
})

describe('with nothing typed', () => {
  it('lists every setting by category', () => {
    const html = list('')
    expect(titles(html)).toEqual([
      'Updates', 'Appearance', 'Keybinds', 'File operations', 'Git', 'Display', 'What the AI sees', 'Web panes', 'For AI agents', 'Shortcuts',
    ])
    for (const name of [
      'Check for update', 'Theme: dark', 'Clear change marks', 'Quick Look', 'Move', 'Copy and duplicate', 'Rename', 'New folder', 'Move to Trash',
      'Allow creating files of any type', 'Auto-sync every', 'Git sign-in...', 'Hide system files', 'Custom patterns', 'Let the AI see my panels',
      'Allow web panes', 'Bookmark address', 'Mouse gestures', 'How to write a web pane', 'Copy agent prompt', 'Show all shortcuts',
    ])
      expect(html, name).toContain(name)
  })

  it('is short: two columns, with the long parts folded', () => {
    expect(css).toContain('.settings-list { columns: 2;')
    expect(list('')).not.toMatch(/<details[^>]* open/)
  })
})

describe('typing', () => {
  it.each([
    ['theme', ['Appearance']],
    ['GESTURES', ['Web panes']],
    ['auto-sync', ['Git']],
    ['system files', ['Display']],
    ['check update', ['Updates']],
    ['let the ai see', ['What the AI sees']],
    ['agent prompt', ['For AI agents']],
    ['any type', ['File operations']],
    ['quick look', ['Keybinds', 'Shortcuts']],
  ])('%s leaves only what matches', (q, want) => {
    expect(titles(list(q))).toEqual(want)
  })

  it('keeps the match usable in place, and drops the other settings of its category', () => {
    const html = list('gestures')
    expect(html).toMatch(/<input type="checkbox"[^>]*><span>Mouse gestures/)
    expect(html).not.toContain('Bookmark address')
    expect(list('system files')).toContain('<textarea')
    expect(list('bookmark')).toMatch(/<details[^>]* open/)
  })

  it('shows the File operations switch with a switch it turns off', () => {
    setFileOps({ master: false })
    expect(list('duplicate')).toContain('Manage files from the Files tree')
    setFileOps({ master: true })
    expect(list('duplicate')).not.toContain('Manage files from the Files tree')
  })

  it('says so when nothing matches', () => {
    expect(list('zzz')).toBe('<div class="settings-list"></div><div class="dim settings-none" role="status">No setting matches &quot;zzz&quot;.</div>')
  })
})
