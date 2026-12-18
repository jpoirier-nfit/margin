import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => null }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

let s: typeof import('./lib/store')
let d: typeof import('./lib/dock')
let ui: typeof import('./ViewMenus')
let views: typeof import('./lib/viewMenus')
let nav: typeof import('./lib/menuNav')

beforeEach(async () => {
  vi.resetModules()
  s = await import('./lib/store')
  d = await import('./lib/dock')
  ui = await import('./ViewMenus')
  views = await import('./lib/viewMenus')
  nav = await import('./lib/menuNav')
  d.setDock({ panels: [{ id: 'tree' }, { id: 'viewer' }], addPanel: () => undefined, getPanel: () => undefined } as never)
  await s.setRoot('/Users/demo/dev/personal/margin')
  await s.setRoot('/Users/demo/dev')
  await s.loadHome()
})

const strip = (ids: string[], active = ids[0]) => {
  const group = { panels: ids.map((id) => ({ id })), activePanel: { id: active } }
  const containerApi = { onDidLayoutChange: () => ({ dispose: () => undefined }) }
  const props = { group, containerApi } as unknown as Parameters<typeof ui.FilesStripActions>[0]
  return renderToStaticMarkup(<ui.FilesStripActions {...props} />)
}

describe('the "+" on the tab strip', () => {
  it('shows on a group with a files view, as a labelled menu button', () => {
    const html = strip(['tree', 'viewer'])
    expect(html).toContain('aria-label="New files view"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('>+</button>')
  })

  it('is absent from groups without a files view', () => {
    expect(strip(['viewer', 'recent'])).toBe('')
  })

  it('is absent while the shown tab of the group is not a files view', () => {
    expect(strip(['tree', 'viewer'], 'viewer')).toBe('')
    expect(strip(['viewer', 'tree:2'], 'tree:2')).toContain('aria-label="New files view"')
  })
})

describe('the "+" menu markup', () => {
  it('is a labelled menu with keyboard hints and a Recent roots submenu that tags open roots', () => {
    const entries = views.plusMenu(s.getApp(), ['/Users/demo/dev'], '/Users/demo/dev', undefined, true)
    const open = nav.openSub(nav.openNav(entries), entries, 2)
    const html = renderToStaticMarkup(<ui.MenuPanel entries={entries} nav={open} label="New files view" />)
    expect(html).toContain('role="menu" aria-label="New files view"')
    expect(html).toContain('New view here</span><kbd class="menu-hint">Cmd-T</kbd>')
    expect(html).toContain('Open folder...</span><kbd class="menu-hint">Cmd-O</kbd>')
    expect(html).toContain('aria-haspopup="menu" aria-expanded="true"')
    expect(html).toContain('role="menu" aria-label="Recent roots"')
    expect(html).toMatch(/<span class="menu-label">~\/dev<\/span><span class="menu-tag">open<\/span>/)
    expect(html).toContain('<span class="menu-label">~/dev/personal/margin</span></button>')
    expect(html).toContain('Or drag a folder onto the tab strip')
    expect((html.match(/role="menuitem"/g) ?? []).length).toBe(5)
  })

  it('gives the focused item the only tab stop', () => {
    const entries = views.plusMenu(s.getApp(), [], null)
    const html = renderToStaticMarkup(<ui.MenuPanel entries={entries} nav={{ ...nav.openNav(entries), index: 1 }} label="m" />)
    expect((html.match(/tabindex="0"/g) ?? []).length).toBe(1)
    expect(html).toMatch(/tabindex="0" data-nav="1"/)
  })
})

describe('the toolbar', () => {
  it('has the root box in ~ form and one options button, and none of the controls that moved into it', () => {
    const html = renderToStaticMarkup(<ui.RootBar onShowHidden={() => undefined} />)
    expect(html).toContain('value="~/dev"')
    expect(html).toContain('aria-label="Files options"')
    expect(html).toContain('>\u2026</button>')
    expect(html).not.toContain('>Browse')
    expect(html).not.toContain('>Recent roots<')
    expect(html).not.toContain('gitignore')
    expect(html).not.toContain('type="checkbox"')
  })

  it('App.tsx renders that root bar and builds no Browse, Recent roots or .gitignore control itself', async () => {
    const app = (await import('./App.tsx?raw')).default
    expect(app).toContain('<RootBar ')
    for (const gone of ['Browse', 'Recent roots', 'respect .gitignore', 'setRespectIgnore', 'forgetRecentRoot']) expect(app).not.toContain(gone)
  })

  it('App.tsx wires the folder drop, the view keys, the home folder and tab following', async () => {
    const app = (await import('./App.tsx?raw')).default
    for (const call of ['bindFolderDrop(e.api)', 'followActiveTab(e.api)', 'useViewShortcuts()', 'void loadHome()', 'leftHeaderActionsComponent={FilesStripActions}'])
      expect(app).toContain(call)
  })

  it('the root bar builds the options menu from the stored "Show hidden files in the tree" setting', async () => {
    const src = (await import('./ViewMenus.tsx?raw')).default
    expect(src).toContain('const { showInTree } = useHidden()')
    expect(src).toContain('optionsMenu(app, openViews().map((v) => v.root), onShowHidden, showInTree)')
  })

  it('the options menu is a labelled menu with a checkbox item, a Filters heading and the footer', () => {
    const entries = views.optionsMenu(s.getApp(), ['/Users/demo/dev'], () => undefined, false)
    const html = renderToStaticMarkup(<ui.MenuPanel entries={entries} nav={nav.openSub(nav.openNav(entries), entries, 1)} label="Files options" />)
    expect(html).toContain('role="menu" aria-label="Files options"')
    expect(html).toMatch(/role="menuitemcheckbox" aria-checked="true"[^>]*>.*?Respect \.gitignore/)
    expect(html).toContain('class="menu-heading">Filters<')
    expect(html).toContain('Filters apply to all views')
    expect(html).toContain('aria-label="Remove ~/dev from recent roots"')
    expect(html).toContain('<div class="menu-row current" role="none">')
  })
})

describe('menu accessibility', () => {
  it('holds only items, separators and hidden decoration inside role=menu, and the notes describe the menu', () => {
    const entries = views.optionsMenu(s.getApp(), [], () => undefined, false)
    const html = renderToStaticMarkup(<ui.MenuPanel entries={entries} nav={nav.openNav(entries)} label="Files options" />)
    expect(html).not.toMatch(/role="(note|presentation)"/)
    expect(html).toContain('<div role="none" aria-hidden="true" class="menu-heading">Filters</div>')
    const id = /<div id="([^"]+)" role="none" aria-hidden="true" class="menu-note">Filters apply to all views<\/div>/.exec(html)?.[1]
    expect(id).toBeTruthy()
    expect(html).toContain(`role="menu" aria-label="Files options" aria-describedby="${id}"`)
  })
})

describe('clampToWindow', () => {
  const view = { width: 800, height: 600 }
  const box = (left: number, top: number, width = 200, height = 300) => ({ right: left + width, bottom: top + height, width, height })

  it.each([
    ['a fixed menu that fits stays', box(100, 100), true, { left: null, top: null }],
    ['a fixed menu past the right edge moves left, 4px in', box(700, 100), true, { left: 596, top: null }],
    ['a fixed menu past the bottom moves up, 4px in', box(100, 400), true, { left: null, top: 296 }],
    ['a fixed menu 4px from the edges still fits', box(596, 296), true, { left: null, top: null }],
    ['a fixed menu within 4px of the right edge moves left', box(598, 100), true, { left: 596, top: null }],
    ['a fixed menu within 4px of the bottom moves up', box(100, 298), true, { left: null, top: 296 }],
    ['a fixed menu wider than the window keeps 4px on the left', box(0, 0, 900, 700), true, { left: 4, top: 4 }],
    ['a menu in the page past the right edge gets a left offset', box(700, 100), false, { left: -104, top: null }],
    ['a menu in the page past the bottom stays where it is', box(100, 400), false, { left: null, top: null }],
  ])('%s', (_what, b, fixed, want) => expect(ui.clampToWindow(b, view, fixed)).toEqual(want))

  it('flips a submenu that would reach past 4px from the right edge', () => {
    expect(ui.submenuFlips(796, 800)).toBe(false)
    expect(ui.submenuFlips(797, 800)).toBe(true)
  })

  it('places the open menu again when the window is resized', async () => {
    const src = (await import('./ViewMenus.tsx?raw')).default
    expect(src).toMatch(/addEventListener\('resize', onResize\)/)
    expect(src).toMatch(/keepInWindow\(panelRef\.current, portal \? anchor\(\) : null\)/)
  })
})
