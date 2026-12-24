import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: async () => true }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))
vi.mock('./lib/api', () => ({ api: {} }))

const { changeBookmark, WebPaneSettings } = await import('./WebPaneSettings')
const store = await import('./lib/settingsStore')

const LOCKED = { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true }
const OPEN = { id: 'b2', name: 'Docs', url: 'http://localhost:3000/', locked: false }

beforeEach(() => store.setWebBookmarks([LOCKED, OPEN]))

describe('the mouse gestures setting', () => {
  const checkbox = () => renderToStaticMarkup(createElement(WebPaneSettings, { onOpen: () => {} })).match(/<input type="checkbox"[^>]*>(?=<span>Mouse gestures)/)?.[0]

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
