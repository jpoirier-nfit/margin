import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: async () => true }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))
vi.mock('./lib/api', () => ({ api: {} }))

const { changeBookmark, openBookmark, switchWebPanes, useWebPaneGroup, WebPaneMenu } = await import('./WebPaneSettings')
const { setDock } = await import('./lib/dock')
const store = await import('./lib/settingsStore')

const LOCKED = { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true }
const OPEN = { id: 'b2', name: 'Docs', url: 'http://localhost:3000/', locked: false }

beforeEach(() => store.setWebBookmarks([LOCKED, OPEN]))

/** The web panes group of Settings with every row's control and fold drawn. */
function Group() {
  const g = useWebPaneGroup(() => {})
  return createElement('div', null, g.warning, g.rows.map((r) => createElement('div', { key: r.id }, r.control, r.fold)))
}
const settings = () => renderToStaticMarkup(createElement(Group))
const switchTag = (name: string) => settings().match(/<input[^>]*type="checkbox"[^>]*>/g)?.find((t) => t.includes(`aria-label="${name}"`))

describe('the mouse gestures setting', () => {
  const checkbox = () => switchTag('Mouse gestures')

  it('is on by default and turns off without touching the bookmarks', () => {
    expect(store.getSettings().webGestures).toBe(true)
    expect(checkbox()).toContain('checked')
    store.setWebGestures(false)
    expect(checkbox()).toBeDefined()
    expect(checkbox()).not.toContain('checked')
    expect(store.getSettings().webBookmarks).toEqual([LOCKED, OPEN])
    store.setWebGestures(true)
  })
})

describe('the Allow web panes switch', () => {
  const menu = () => renderToStaticMarkup(createElement(WebPaneMenu, { onOpen: () => {} }))
  const checkbox = () => switchTag('Allow web panes')
  afterEach(() => {
    switchWebPanes(true)
    setDock(null)
  })

  it('is on by default', () => {
    expect(store.getSettings().webPanes).toBe(true)
    expect(checkbox()).toContain('checked')
  })

  it('off closes the open panes, locked ones too, blocks opening and hides the bookmarks; on brings them back', () => {
    const panels = [{ id: 'viewer' }, { id: 'web:1', params: { bookmark: 'b1' } }, { id: 'web:2', params: { bookmark: 'b2' } }]
    const dock = { panels, removePanel: (p: { id: string }) => void panels.splice(panels.findIndex((x) => x.id === p.id), 1) }
    setDock(dock as unknown as Parameters<typeof setDock>[0])
    switchWebPanes(false)
    expect(panels.map((p) => p.id)).toEqual(['viewer'])
    expect(openBookmark('b1')).toMatch(/turned off/)
    expect(checkbox()).toBeDefined()
    expect(checkbox()).not.toContain('checked')
    for (const html of [settings(), menu()]) expect(html).not.toContain('Dashboard')
    expect(menu()).toContain('turned off')
    expect(settings()).not.toContain('Bookmark address')

    switchWebPanes(true)
    expect(store.getSettings().webBookmarks).toEqual([LOCKED, OPEN])
    for (const html of [settings(), menu()]) expect(html).toContain('Dashboard')
  })

  it('is out of reach of the code that carries out AI requests', async () => {
    const sources = [
      (await import('./lib/bridge.ts?raw')).default,
      (await import('./lib/paneControlStore.ts?raw')).default,
      (await import('./lib/panelPicture.ts?raw')).default,
    ]
    for (const src of sources) expect(src).not.toMatch(/setWebPanes|switchWebPanes|saveSettings|SETTINGS_KEY|margin\.settings/)
  })
})

describe('changing a locked bookmark in Settings', () => {
  it.each(['delete', 'unlock'] as const)('asks before it can %s one, and a no keeps it', async (what) => {
    const confirm = vi.fn(async () => false)
    expect(await changeBookmark('b1', what, confirm)).toBe(false)
    expect(confirm).toHaveBeenCalledWith(LOCKED, what)
    expect(store.getSettings().webBookmarks).toEqual([LOCKED, OPEN])
  })

  it('deletes or unlocks after a yes', async () => {
    expect(await changeBookmark('b1', 'unlock', async () => true)).toBe(true)
    expect(store.getSettings().webBookmarks[0].locked).toBe(false)
    store.setWebBookmarks([LOCKED, OPEN])
    expect(await changeBookmark('b1', 'delete', async () => true)).toBe(true)
    expect(store.getSettings().webBookmarks).toEqual([OPEN])
  })

  it('does not ask for an unlocked one', async () => {
    const confirm = vi.fn(async () => false)
    expect(await changeBookmark('b2', 'delete', confirm)).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(store.getSettings().webBookmarks).toEqual([LOCKED])
  })

  it('keeps the id counter when a bookmark goes', async () => {
    store.setWebBookmarks([LOCKED, OPEN], 5)
    await changeBookmark('b2', 'delete', async () => true)
    expect(store.getSettings().webBookmarkSeq).toBe(5)
  })

  it('never moves the id counter back', () => {
    store.setWebBookmarks([LOCKED, OPEN], 7)
    store.setWebBookmarks([LOCKED], 3)
    expect(store.getSettings().webBookmarkSeq).toBe(7)
  })
})
