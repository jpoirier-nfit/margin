import type { IDockviewPanelProps } from 'dockview-react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

// Static markup reads a store's server snapshot, which is empty for the pane models: read the live one instead.
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const live = { useSyncExternalStore: (_: unknown, get: () => unknown) => get() } as unknown as Partial<typeof react>
  return { ...react, ...live, default: { ...react, ...live } }
})
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('../lib/store', async (orig) => ({ ...(await orig<object>()), useApp: () => ({ root: '/r', tick: 0, changed: [] }) }))
vi.mock('../lib/fileRev', () => ({ useFileRev: () => 0 }))
const got = vi.hoisted(() => ({ highlights: undefined as unknown }))
vi.mock('./ViewerPane', () => ({ Body: (p: { highlights?: unknown }) => ((got.highlights = p.highlights), null) }))
const swipes = vi.hoisted(() => ({ pane: null as import('../lib/swipe').SwipePane | null }))
vi.mock('./SwipeLabel', () => ({ Swipes: (p: typeof swipes) => ((swipes.pane = p.pane), null) }))
vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }))

const { SplitPane } = await import('./SplitPane')
const { getPane, handlePaneRequest, paneLoaded } = await import('../lib/paneControlStore')

it('hands the AI pane\'s highlights to its preview, and none to the owner\'s pane of the same file', () => {
  const path = '/r/a.md'
  const show = (owner: boolean) => renderToStaticMarkup(<SplitPane {...({ params: { path, owner } } as unknown as IDockviewPanelProps<{ path?: unknown; owner?: unknown }>)} />)
  paneLoaded(path, 'a\n\nb', 4, false, false)
  handlePaneRequest({ id: 1, path, ops: [{ op: 'highlight', id: 'h', line: 3, toLine: 3, startCol: null, endCol: null, colour: 'red', note: null }], stopOnError: true }, () => true)
  show(false)
  expect(got.highlights).toBe(getPane(path)?.highlights)
  expect(got.highlights).toHaveLength(1)
  show(true)
  expect(got.highlights).toBeUndefined()
})

it('reads swipes for its own file, and a pull closes this pane', () => {
  const close = vi.fn()
  renderToStaticMarkup(<SplitPane {...({ api: { close }, params: { path: '/r/a.md' } } as unknown as IDockviewPanelProps<{ path?: unknown; owner?: unknown }>)} />)
  expect(swipes.pane?.file()).toBe('/r/a.md')
  swipes.pane?.close()
  expect(close).toHaveBeenCalledTimes(1)
})
