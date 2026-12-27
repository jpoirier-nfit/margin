import type { IDockviewPanelProps } from 'dockview-react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({
  api: {
    assetUrl: (p: string) => `asset://${p}`,
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
vi.mock('../lib/previewAccess', async (orig) => ({ ...(await orig<typeof import('../lib/previewAccess')>()), useMediaPath: (p: string) => p }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

let split: typeof import('./SplitPane')
let zoom: typeof import('../lib/previewZoom')
let store: typeof import('../lib/store')

beforeEach(async () => {
  vi.resetModules()
  store = await import('../lib/store')
  await store.setRoot('/r')
  zoom = await import('../lib/previewZoom')
  split = await import('./SplitPane')
})

const render = (path: string) =>
  renderToStaticMarkup(<split.SplitPane {...({ params: { path } } as unknown as IDockviewPanelProps<{ path?: unknown }>)} />)

describe('the AI split pane', () => {
  it('shows text at the preview font size, with no zoom controls', () => {
    zoom.setFontSize(20)
    const html = render('/r/src/a.ts')
    expect(html).toContain('style="--preview-font:20px"')
    expect(html).not.toContain('zoom-controls')
  })

  it('leaves images and video unzoomed', () => {
    for (const path of ['/r/a.png', '/r/a.mp4']) {
      const html = render(path)
      expect(html).toContain('class="media"')
      expect(html).not.toContain('zoomable')
      expect(html).not.toContain('--preview-font')
    }
  })
})

describe('a split pane the owner made', () => {
  it('shows the file without the AI mark', () => {
    const own = renderToStaticMarkup(<split.SplitPane {...({ params: { path: '/r/a.png', owner: true } } as unknown as IDockviewPanelProps<{ path?: unknown }>)} />)
    expect(own).toContain('class="media"')
    expect(own).not.toContain('doc-spark')
    expect(render('/r/a.png')).toContain('doc-spark')
  })
})

describe('an SVG in a split pane', () => {
  const own = (path: string) =>
    renderToStaticMarkup(<split.SplitPane {...({ params: { path, owner: true } } as unknown as IDockviewPanelProps<{ path?: unknown }>)} />)

  it('zooms in the owner\'s pane, with the controls in its header', () => {
    expect(own('/r/a.svg')).toContain('class="media zoomable"')
    expect(own('/r/a.svg')).toContain('zoom-controls')
    expect(own('/r/a.png')).not.toContain('zoom')
  })

  it('fits the width of the AI\'s pane, which does not zoom under its drawings', () => {
    expect(render('/r/a.svg')).toContain('class="vector"')
    expect(render('/r/a.svg')).not.toContain('zoom')
    expect(render('/r/a.png')).not.toContain('vector')
  })
})

describe('the AI split pane overlay', () => {
  it('wraps the scrolled body in a stage for the pane layer, and draws nothing before the AI does', () => {
    const html = render('/r/src/a.ts')
    expect(html).toContain('class="pane-stage"')
    expect(html).toContain('class="viewer-body pane-body"')
    expect(html).not.toContain('pane-overlay')
  })
})

describe('the Preview pane', () => {
  it('shows zoom controls for the file, and none while a Diff tab the AI asked for shows', async () => {
    const { ViewerPane } = await import('./ViewerPane')
    const git = await import('../lib/gitStore')
    store.openFile('/r/src/a.ts', true)
    expect(renderToStaticMarkup(<ViewerPane />)).toContain('zoom-controls')
    git.showAiDiff('/r/src/a.ts', '/r', 'HEAD~1')
    expect(renderToStaticMarkup(<ViewerPane />)).not.toContain('zoom-controls')
  })
})
