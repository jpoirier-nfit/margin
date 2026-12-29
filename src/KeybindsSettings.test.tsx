import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'

/** The section's `useState` slots, kept between draws, so a test can click and press keys without a DOM. */
const state = vi.hoisted(() => ({ slots: [] as unknown[], next: 0 }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (initial: unknown) => {
    const i = state.next++
    if (!(i in state.slots)) state.slots[i] = initial
    return [state.slots[i], (v: unknown) => void (state.slots[i] = v)]
  },
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.mock('./lib/settingsStore', async (orig) => {
  const real = await orig<typeof import('./lib/settingsStore')>()
  return { ...real, useSettings: real.getSettings }
})

const { KeybindsSection } = await import('./KeybindsSettings')
const { getSettings } = await import('./lib/settingsStore')
const { DEFAULT_KEYBINDS } = await import('./lib/keys')

type Props = Record<string, unknown> & { children?: unknown }
const find = (node: unknown, match: (type: unknown, p: Props) => boolean): Props[] => {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, match))
  if (typeof node !== 'object' || node === null || !('props' in node)) return []
  const el = node as { type: unknown; props: Props }
  return [...(match(el.type, el.props) ? [el.props] : []), ...find(el.props.children, match)]
}
const draw = () => {
  state.next = 0
  return KeybindsSection()
}
const text = () => renderToStaticMarkup(draw()).replace(/<[^>]+>/g, '|')
const button = (label: string) => find(draw(), (t, p) => t === 'button' && String(p['aria-label']).startsWith(label))[0]
const click = (label: string) => (button(label).onClick as (e: unknown) => void)({ currentTarget: { focus: () => {} } })
const press = (label: string, key: string, more: object = {}) => {
  const e = { key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...more }
  ;(button(label).onKeyDown as (e: unknown) => void)(e)
  return e
}

beforeEach(() => {
  state.slots = []
})

it('shows both keys', () => {
  expect(text()).toMatch(/Clear change marks\|+Space\|/)
  expect(text()).toMatch(/Quick Look\|+Shift-Space\|/)
})

it('a click then a key changes it, and Reset puts the default back', () => {
  click('Clear change marks')
  expect(text()).toContain('Press a key')
  const e = press('Clear change marks', 'j')
  expect(e.preventDefault).toHaveBeenCalled()
  expect(e.stopPropagation).toHaveBeenCalled()
  expect(getSettings().keybinds.clearMarks).toEqual({ key: 'j' })
  expect(text()).toMatch(/Clear change marks\|+J\|/)
  click('Reset Clear change marks')
  expect(getSettings().keybinds).toEqual(DEFAULT_KEYBINDS)
})

it('a taken key is refused with one line saying by what, and the old key stays', () => {
  click('Clear change marks')
  press('Clear change marks', ' ', { shiftKey: true })
  const alerts = find(draw(), (_, p) => p.role === 'alert')
  expect(alerts.map((a) => a.children)).toEqual(['Shift-Space is taken by Quick Look.'])
  expect(getSettings().keybinds).toEqual(DEFAULT_KEYBINDS)
})

it('Escape stops waiting without changing the key or closing Settings', () => {
  click('Quick Look')
  const e = press('Quick Look', 'Escape')
  expect(e.stopPropagation).toHaveBeenCalled()
  expect(text()).not.toContain('Press a key')
  expect(find(draw(), (_, p) => p.role === 'alert')).toEqual([])
  expect(getSettings().keybinds).toEqual(DEFAULT_KEYBINDS)
})
