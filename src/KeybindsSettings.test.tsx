import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

const { useKeybindGroup } = await import('./KeybindsSettings')
const { setKeybind } = await import('./lib/settingsStore')
const { DEFAULT_KEYBINDS } = await import('./lib/keys')

// Changing, cancelling and refusing a key are tested through the palette, in SettingsMenu.test.tsx.
function Controls() {
  return useKeybindGroup().rows.map((r) => <div key={r.id}>{r.name}: {r.control}</div>)
}
const text = () => renderToStaticMarkup(<Controls />).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')

it('shows each key in its box with Change, and Reset only for one that was changed', () => {
  expect(text()).toBe('|Clear change marks: |Space|Change|Quick Look: |Shift-Space|Change|')
  setKeybind('clearMarks', { key: 'j' })
  expect(text()).toBe('|Clear change marks: |J|Reset|Change|Quick Look: |Shift-Space|Change|')
  setKeybind('clearMarks', DEFAULT_KEYBINDS.clearMarks)
})
