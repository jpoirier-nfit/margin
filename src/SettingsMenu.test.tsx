import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** While `direct`, a component is called as a function: its state is kept in `slots`, its refs in `refs`, and its effects
 *  are recorded, so a test can click, type and press keys without a DOM. */
const hooks = vi.hoisted(() => ({
  direct: false, slots: [] as unknown[], next: 0, refs: [] as { current: unknown }[], nextRef: 0, effects: [] as (() => void | (() => void))[],
}))
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => {
    if (!hooks.direct) return react.useState(init)
    const i = hooks.next++
    if (!(i in hooks.slots)) hooks.slots[i] = init
    return [hooks.slots[i], (v: unknown) => void (hooks.slots[i] = v)]
  }) as typeof react.useState
  const useRef = ((init?: unknown) => (hooks.direct ? (hooks.refs[hooks.nextRef++] ??= { current: init }) : react.useRef(init))) as typeof react.useRef
  const useEffect = ((fn: () => void, deps?: unknown[]) => (hooks.direct ? void hooks.effects.push(fn) : react.useEffect(fn, deps))) as typeof react.useEffect
  const useSyncExternalStore = ((sub, get, server) => (hooks.direct ? get() : react.useSyncExternalStore(sub, get, server ?? get))) as typeof react.useSyncExternalStore
  const all = { useState, useRef, useEffect, useSyncExternalStore }
  return { ...react, ...all, default: { ...react, ...all } }
})
const theme = vi.hoisted(() => ({ now: 'dark' }))
vi.mock('./lib/api', () => ({ api: {} }))
vi.mock('./lib/theme', async () => ({
  useThemeSetting: () => theme.now,
  nextSetting: (await import('./lib/themeModel')).nextSetting,
  setThemeSetting: (t: string) => void (theme.now = t),
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

/** An element as the key handling sees it: its tag, what it is inside, and focus. */
class El {
  focused = 0
  constructor(public tag: string, public parent: El | null = null, public cls = '') {}
  matches(s: string) {
    return this.tag !== 'checkbox' && s.split(',').some((p) => p.trim().split(':')[0] === this.tag)
  }
  closest(s: string): El | null {
    return s === `.${this.cls}` ? this : (this.parent?.closest(s) ?? null)
  }
  contains(t: El | null): boolean {
    return t !== null && (t === this || this.contains(t.parent))
  }
  querySelector() {
    return null
  }
  focus() {
    this.focused++
  }
}
const body = new El('body')
const box = new El('div', body)
const search = new El('input', box)
const inBox = (tag: string, cls = '') => new El(tag, box, cls)
vi.stubGlobal('Element', El)
vi.stubGlobal('document', { body })

const { SettingsMenu, SettingsPalette } = await import('./SettingsMenu')
const { DEFAULT_KEYBINDS } = await import('./lib/keys')
const { getSettings, setFileOps, setKeybind, setWebPanes } = await import('./lib/settingsStore')
// @ts-expect-error type error without @types/node package
const { readFileSync } = await import('node:fs')
const css: string = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const rule = (selector: string) => css.split('\n').find((l) => l.startsWith(`${selector} {`)) ?? ''

const updates = { status: null, release: { kind: 'idle' }, mode: 'release', message: null, asking: false }
const close = vi.fn()
type Props = Record<string, unknown> & { children?: unknown }
const find = (node: unknown, match: (type: unknown, p: Props) => boolean): Props[] => {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, match))
  if (typeof node !== 'object' || node === null || !('props' in node)) return []
  const el = node as { type: unknown; props: Props }
  return [...(match(el.type, el.props) ? [el.props] : []), ...find(el.props.children, match)]
}
const direct = <T,>(component: () => T): T => {
  Object.assign(hooks, { direct: true, next: 0, nextRef: 0, effects: [] })
  try {
    return component()
  } finally {
    hooks.direct = false
  }
}
let asking = false
const draw = () => {
  const tree = direct(() => SettingsPalette({ updates: { ...updates, asking } as never, close }))
  hooks.refs[0].current = box
  hooks.refs[1].current = search
  return tree
}
const text = (node: unknown) => renderToStaticMarkup(node as never).replace(/<[^>]+>/g, '|')
const field = () => find(draw(), (_, p) => p['aria-label'] === 'Find a setting')[0]
const type = (value: string) => (field().onChange as (e: unknown) => void)({ target: { value } })
const labelled = (label: string) => find(draw(), (_, p) => p['aria-label'] === label)[0]
const click = (label: string) => (labelled(label).onClick as () => void)()
const headings = () => find(draw(), (_, p) => p.className === 'search-group').map((p) => p.children)
const isRow = (_: unknown, p: Props) => String(p.className).startsWith('search-row')
const nameOf = (row: Props) => text(find(row.children, (t) => t === 'label')[0].children).split('|').filter(Boolean)[0]
const names = () => find(draw(), isRow).map(nameOf)
const active = () => find(draw(), (t, p) => isRow(t, p) && String(p.className).includes(' active')).map(nameOf)

/** Presses a key as a window with the palette's listeners sees it: capture ones first, until one stops the press. */
const listen = () => {
  const on: { type: string; fn: (e: unknown) => void; capture: boolean }[] = []
  vi.stubGlobal('window', { addEventListener: (t: string, fn: (e: unknown) => void, capture = false) => void on.push({ type: t, fn, capture }), removeEventListener: () => {} })
  draw()
  hooks.effects.forEach((f) => f())
  return on
}
const press = (key: string, target: unknown = search, more: object = {}) => {
  const all = listen().filter((l) => l.type === 'keydown')
  let stopped = false
  const e = {
    key, target, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
    preventDefault: vi.fn(), stopImmediatePropagation: () => void (stopped = true), ...more,
  }
  for (const l of [...all.filter((x) => x.capture), ...all.filter((x) => !x.capture)]) if (!stopped) l.fn(e)
  return { taken: e.preventDefault.mock.calls.length > 0, stopped }
}
const mouseDown = (target: unknown) => listen().filter((l) => l.type === 'mousedown').forEach((l) => l.fn({ target }))

beforeEach(() => {
  hooks.slots = []
  hooks.refs = []
  search.focused = 0
  asking = false
  theme.now = 'dark'
  close.mockClear()
})
afterEach(() => {
  setKeybind('clearMarks', { key: 'F18' })
  setKeybind('quickLook', DEFAULT_KEYBINDS.quickLook)
  setKeybind('clearMarks', DEFAULT_KEYBINDS.clearMarks)
  setFileOps({ master: true, move: true })
  setWebPanes(true)
})

describe('the Settings button', () => {
  it('opens the palette and closes it again', () => {
    const menu = () => direct(() => SettingsMenu({ updates: updates as never }))
    const palette = () => find(menu(), (t) => t === SettingsPalette)
    const button = () => find(menu(), (t, p) => t === 'button' && 'aria-expanded' in p)[0]
    expect(palette()).toHaveLength(0)
    ;(button().onClick as () => void)()
    expect(palette()).toHaveLength(1)
    ;(palette()[0].close as () => void)()
    expect(palette()).toHaveLength(0)
  })

  it('the palette is centred over the dimmed window, with the cursor in "Find a setting"', () => {
    expect(find(draw(), (_, p) => p.role === 'dialog')).toHaveLength(1)
    expect(field()).toMatchObject({ autoFocus: true, placeholder: 'Find a setting' })
    expect(rule('.palette')).toMatch(/position: fixed; inset: 0; margin: auto;/)
    const backdrop = find(draw(), (_, p) => p.className === 'modal-backdrop')
    expect(backdrop).toHaveLength(1)
    expect(rule('.modal-backdrop')).toMatch(/inset: 0;.*background: rgba\(0,0,0,\.4\)/)
    ;(backdrop[0].onClick as () => void)()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('in a short window the rows scroll and the field stays', () => {
    expect(rule('.palette')).toMatch(/display: flex; flex-direction: column;.*height: min\(560px, 84vh\)/)
    expect(rule('.palette > .search-input')).toContain('flex: none')
    expect(rule('.palette > .search-body')).toMatch(/flex: 1; min-height: 0;/)
    expect(rule('.search-body')).toContain('overflow: auto')
    const scroller = find(draw(), (_, p) => p.className === 'search-body')[0]
    expect(find(scroller.children, (_, p) => p['aria-label'] === 'Find a setting')).toHaveLength(0)
    expect(find(scroller.children, isRow).length).toBeGreaterThan(20)
  })
})

describe('the rows', () => {
  it('has every setting, under its category', () => {
    expect(headings()).toEqual([
      'Updates', 'Appearance', 'Keybinds', 'File operations', 'Git', 'Hide system files', 'What the AI sees', 'Web panes', 'For AI agents', 'Shortcuts',
    ])
    expect(names()).toEqual([
      'Margin updates', 'Theme', 'Clear change marks', 'Quick Look',
      'File operations', 'Move', 'Copy and duplicate', 'Rename', 'New folder', 'Move to Trash', 'Allow creating files of any type',
      'Auto-sync', 'Auto-sync every', 'Git sign-in',
      'macOS', 'Windows', 'Editor swap and temp files', 'Python caches', 'Logs and lock files', 'Custom patterns',
      'Let the AI see my panels', 'Allow web panes', 'Bookmarks (0)', 'Mouse gestures', 'How to write a web pane',
      'Copy agent prompt', 'Keyboard shortcuts',
    ])
  })

  it('gives each row a name, a description and a control', () => {
    for (const r of find(draw(), isRow)) {
      const [label, control] = r.children as { props: Props }[]
      expect(text(label.props.children).split('|').filter(Boolean).length, nameOf(r)).toBeGreaterThanOrEqual(2)
      expect(find(control, (t) => ['input', 'button', 'select'].includes(t as string)).length, nameOf(r)).toBeGreaterThan(0)
    }
  })

  it('Theme is System, Light, Dark', () => {
    const buttons = () => find(labelled('Theme').children, (t) => t === 'button')
    expect(buttons().map((b) => [b.children, b['aria-pressed']])).toEqual([['System', false], ['Light', false], ['Dark', true]])
    ;(buttons()[1].onClick as () => void)()
    expect(theme.now).toBe('light')
    expect(buttons().map((b) => b['aria-pressed'])).toEqual([false, true, false])
  })

  it('opens the longer parts in place, one at a time', () => {
    const folds = () => find(draw(), (_, p) => p.className === 'setting-fold')
    expect(folds()).toHaveLength(0)
    click('Show Custom patterns')
    expect(text(folds()[0].children)).toContain('Custom patterns, one per line')
    click('Show Bookmarks (0)')
    expect(folds()).toHaveLength(1)
    expect(renderToStaticMarkup(folds()[0].children as never)).toContain('aria-label="Bookmark address"')
    click('Hide Bookmarks (0)')
    expect(folds()).toHaveLength(0)
  })
})

describe('typing', () => {
  it.each([
    ['theme', ['Appearance'], ['Theme']],
    ['keybinds', ['Keybinds'], ['Clear change marks', 'Quick Look']],
    ['GESTURES', ['Web panes'], ['Mouse gestures']],
    ['system files', ['Hide system files'], null],
    ['check update', ['Updates'], ['Margin updates']],
    ['let the ai see', ['What the AI sees'], ['Let the AI see my panels']],
    ['agent prompt', ['For AI agents'], ['Copy agent prompt']],
    ['any type', ['File operations'], ['Allow creating files of any type']],
    ['quick look', ['Keybinds', 'Shortcuts'], ['Quick Look', 'Keyboard shortcuts']],
  ])('%s leaves the rows that match, each under its heading', (q, wantHeadings, wantNames) => {
    type(q)
    expect(headings()).toEqual(wantHeadings)
    if (wantNames) expect(names()).toEqual(wantNames)
  })

  it('shows the shortcuts that match', () => {
    type('pinned')
    const list = text(find(draw(), (_, p) => p.className === 'shortcuts-list')[0].children)
    expect(list).toContain('Cmd-1 to Cmd-9')
    expect(list).not.toContain('Cmd-W')
  })

  it('finds the switch that a setting it turns off needs first', () => {
    type('duplicate')
    expect(names()).toEqual(['Copy and duplicate'])
    setFileOps({ master: false })
    expect(names()).toEqual(['File operations', 'Copy and duplicate'])
    type('gestures')
    setWebPanes(false)
    expect(names()).toEqual(['Allow web panes'])
  })

  it('says so when nothing matches, and Return then does nothing', () => {
    type('zzz')
    expect(headings()).toEqual([])
    expect(text(find(draw(), (_, p) => p.role === 'status')[0].children)).toBe('No setting matches &quot;zzz&quot;.')
    press('ArrowDown')
    press('Enter')
    expect(close).not.toHaveBeenCalled()
  })
})

describe('the keys', () => {
  it('Up and Down move and stop at the ends; typing starts at the first match again', () => {
    expect(active()).toEqual(['Margin updates'])
    press('ArrowUp')
    expect(active()).toEqual(['Margin updates'])
    press('ArrowDown')
    press('ArrowDown')
    expect(active()).toEqual(['Clear change marks'])
    press('ArrowUp')
    expect(active()).toEqual(['Theme'])
    type('web panes')
    expect(active()).toEqual(['Allow web panes'])
    for (let i = 0; i < 9; i++) press('ArrowDown')
    expect(active()).toEqual(names().slice(-1))
  })

  it('Return changes the row: a switch turns, a choice steps on, a longer part opens', () => {
    type('drag and drop')
    expect(active()).toEqual(['Move'])
    press('Enter')
    expect(getSettings().fileOps.move).toBe(false)
    press('Enter', search, { repeat: true })
    expect(getSettings().fileOps.move).toBe(false)
    type('theme')
    for (const next of ['system', 'light', 'dark']) {
      press('Enter')
      expect(theme.now).toBe(next)
    }
    type('custom patterns')
    press('Enter')
    expect(labelled('Hide Custom patterns')).toBeDefined()
  })

  it('Return leaves a switch alone while another one turns it off', () => {
    setFileOps({ master: false })
    type('drag and drop')
    press('ArrowDown')
    expect(active()).toEqual(['Move'])
    press('Enter')
    expect(getSettings().fileOps.move).toBe(true)
  })

  it('Escape closes, also from a field in the palette', () => {
    press('a')
    expect(close).not.toHaveBeenCalled()
    press('Escape')
    press('Escape', inBox('textarea'))
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('work after a click left focus on the page, and go back to the search', () => {
    press('ArrowDown', body)
    expect(active()).toEqual(['Theme'])
    expect(search.focused).toBe(1)
    const onClick = (target: El, detail = 1) => (find(draw(), (_, p) => p.className === 'search-body')[0].onClick as (e: unknown) => void)({ target, detail })
    onClick(inBox('button'))
    expect(search.focused).toBe(2)
    onClick(inBox('button'), 0)
    onClick(inBox('select'))
    onClick(new El('button', inBox('div', 'setting-fold')))
    expect(search.focused).toBe(2)
  })

  it('leave a field, a focused button and what is over the palette alone', () => {
    for (const key of ['ArrowDown', 'Enter']) expect(press(key, inBox('textarea')).taken).toBe(false)
    expect(press('Enter', inBox('button')).taken).toBe(false)
    expect(press('ArrowDown', new El('button', body)).taken).toBe(false)
    asking = true
    expect(press('Escape', body).taken).toBe(false)
    expect(close).not.toHaveBeenCalled()
  })

  it('Space types a space in the search and in every other field', () => {
    for (const target of [search, inBox('input'), inBox('textarea')])
      for (const shiftKey of [false, true]) expect(press(' ', target, { shiftKey })).toEqual({ taken: false, stopped: false })
    type('auto sync ')
    expect(field().value).toBe('auto sync ')
  })
})

describe('changing a key', () => {
  const keybox = (row: string) => {
    const r = find(draw(), (t, p) => isRow(t, p) && nameOf(p) === row)[0]
    return find(r.children, (_, p) => String(p.className).startsWith('keybox'))[0].children
  }

  it.each(['the Change button', 'Return'])('%s waits for a key, and the next one saves', (how) => {
    type('clear change')
    expect(keybox('Clear change marks')).toBe('Space')
    if (how === 'Return') press('Enter')
    else click('Change Clear change marks')
    expect(keybox('Clear change marks')).toBe('Press a key')
    // Focus is still in the search field: the key must be saved, not typed.
    expect(press('j')).toEqual({ taken: true, stopped: true })
    expect(getSettings().keybinds.clearMarks).toEqual({ key: 'j' })
    expect(keybox('Clear change marks')).toBe('J')
    expect(press('j').taken).toBe(false)
    click('Reset Clear change marks')
    expect(getSettings().keybinds).toEqual(DEFAULT_KEYBINDS)
  })

  it('Escape keeps the old key and the palette open; the next Escape closes it', () => {
    click('Change Quick Look')
    press('Escape')
    expect(keybox('Quick Look')).toBe('Shift-Space')
    expect(close).not.toHaveBeenCalled()
    press('Escape')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('Cancel, or a click elsewhere, keeps the old key and the palette open', () => {
    click('Change Quick Look')
    mouseDown(new El('button', inBox('span', 'keybind')))
    expect(keybox('Quick Look')).toBe('Press a key')
    click('Cancel changing Quick Look')
    expect(keybox('Quick Look')).toBe('Shift-Space')
    click('Change Quick Look')
    mouseDown(search)
    expect(keybox('Quick Look')).toBe('Shift-Space')
    expect(getSettings().keybinds).toEqual(DEFAULT_KEYBINDS)
    expect(close).not.toHaveBeenCalled()
  })

  it('waits on through a modifier and a held key', () => {
    click('Change Quick Look')
    press('Shift', search, { shiftKey: true })
    press('Enter', search, { repeat: true })
    expect(keybox('Quick Look')).toBe('Press a key')
  })

  it.each([
    [' ', { shiftKey: true }, 'Shift-Space is taken by Quick Look.'],
    ['Enter', {}, 'Enter is taken by renaming in the tree.'],
  ])('refuses a taken key (%j) with a short reason, and the old one stays', (key, more, why) => {
    const alerts = () => find(draw(), (_, p) => p.role === 'alert').map((p) => p.children)
    click('Change Clear change marks')
    press(key, search, more)
    expect(alerts()).toEqual([why])
    expect(getSettings().keybinds).toEqual(DEFAULT_KEYBINDS)
    click('Change Clear change marks')
    expect(alerts()).toEqual([])
  })
})

it('is built from the file search\'s own parts', () => {
  const html = renderToStaticMarkup(<SettingsPalette updates={updates as never} close={() => {}} />)
  for (const part of ['search-input', 'search-body', 'search-group', 'search-row']) {
    expect(html).toContain(`class="${part}`)
    expect(rule(`.${part}`), part).not.toBe('')
  }
  expect(css).toContain('[data-theme="light"] .search-row.active { background: var(--sel); }')
})
