import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Effects run during a server render here, and rerun only when their dependencies change, as in the browser. */
const fx = vi.hoisted(() => ({ i: 0, deps: [] as unknown[][] }))
vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>()
  const useEffect = (run: () => unknown, deps?: unknown[]) => {
    const k = fx.i++
    const prev = fx.deps[k]
    if (!deps || !prev || deps.length !== prev.length || deps.some((d, j) => !Object.is(d, prev[j]))) {
      fx.deps[k] = deps ?? []
      run()
    }
  }
  return { ...react, default: { ...react, useEffect }, useEffect }
})
vi.mock('dockview-react', () => ({
  DockviewDefaultTab: (p: { title?: string }) => <span className="tab" title={p.title} />,
}))
vi.mock('./lib/api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    homeDir: async () => '/Users/demo',
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

let s: typeof import('./lib/store')
let ui: typeof import('./PaneActions')

beforeEach(async () => {
  fx.deps = []
  vi.resetModules()
  s = await import('./lib/store')
  ui = await import('./PaneActions')
  await s.setRoot('/Users/demo/dev')
})

/** One tab's api and the dock around it; records titles set and events subscribed. */
function fakeTab(id: string, ids: string[]) {
  const titles: string[] = []
  const subscribed: string[] = []
  const api = { id, setTitle: (t: string) => titles.push(t), location: { type: 'grid' } }
  const on = (what: string) => () => (subscribed.push(what), { dispose: () => undefined })
  const containerApi = { panels: ids.map((p) => ({ id: p })), onDidAddPanel: on('add'), onDidRemovePanel: on('remove') }
  const render = () => {
    fx.i = 0
    const props = { api, containerApi } as unknown as Parameters<typeof ui.PaneTab>[0]
    return renderToStaticMarkup(<ui.PaneTab {...props} />)
  }
  return { titles, subscribed, render }
}

describe('the files tab', () => {
  it('is titled by its full path until home is known, then in ~ form', async () => {
    const tab = fakeTab('tree', ['tree', 'viewer'])
    tab.render()
    expect(tab.titles).toEqual(['/Users/demo/dev'])
    tab.render()
    expect(tab.titles).toEqual(['/Users/demo/dev'])
    await s.loadHome()
    tab.render()
    expect(tab.titles).toEqual(['/Users/demo/dev', '~/dev'])
  })

  it('shows the full absolute path as its tooltip, not the short title', async () => {
    await s.loadHome()
    expect(fakeTab('tree', ['tree']).render()).toContain('title="/Users/demo/dev"')
  })

  it('counts a second view of the same root among all open files tabs', async () => {
    await s.loadHome()
    s.addTreePane('/Users/demo/dev')
    const tab = fakeTab('tree:2', ['tree', 'tree:2', 'viewer'])
    tab.render()
    expect(tab.titles).toEqual(['~/dev (2)'])
  })

  it('redraws when a pane is added or removed, so the counters stay right', () => {
    const tab = fakeTab('tree', ['tree'])
    tab.render()
    expect(tab.subscribed.sort()).toEqual(['add', 'remove'])
  })

  it('leaves other tabs alone: no title set, no subscriptions', () => {
    const tab = fakeTab('viewer', ['tree', 'viewer'])
    tab.render()
    expect(tab.titles).toEqual([])
    expect(tab.subscribed).toEqual([])
  })
})
