import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, loadSettings, parseSettings, saveSettings, SETTINGS_KEY } from './settings'

function memoryStore(initial: Record<string, string> = {}) {
  const data = { ...initial }
  return {
    data,
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => {
      data[k] = v
    },
  }
}

describe('settings', () => {
  it('defaults turn everything on except creating any file type', () => {
    expect(DEFAULT_SETTINGS.fileOps).toEqual({
      master: true, move: true, copy: true, rename: true, newFolder: true, trash: true, newFileAnyType: false,
    })
  })

  it('falls back to the defaults for missing or corrupt data', () => {
    for (const raw of [null, '', 'not json', '[]', '42', '{"fileOps": "yes"}', '{"fileOps": [true]}', '{"fileOps": null}']) {
      expect(parseSettings(raw)).toEqual(DEFAULT_SETTINGS)
    }
  })

  it('keeps valid fields and replaces bad ones one at a time', () => {
    const s = parseSettings(JSON.stringify({ fileOps: { master: false, move: 'no', newFileAnyType: true, extra: 1 } }))
    expect(s.fileOps).toEqual({ ...DEFAULT_SETTINGS.fileOps, master: false, newFileAnyType: true })
  })

  it('a corrupt master or Trash switch is off, while a missing one takes its default', () => {
    const corrupt = parseSettings(JSON.stringify({ fileOps: { master: 'yes', trash: 1, copy: null } }))
    expect(corrupt.fileOps).toEqual({ ...DEFAULT_SETTINGS.fileOps, master: false, trash: false })
    expect(parseSettings(JSON.stringify({ fileOps: { rename: false } })).fileOps).toEqual({ ...DEFAULT_SETTINGS.fileOps, rename: false })
  })

  it('round-trips through the store under its own key', () => {
    const store = memoryStore()
    const changed = {
      fileOps: { ...DEFAULT_SETTINGS.fileOps, rename: false },
      preview: { fontSize: 18, mediaZoom: { image: 2, video: 'fit' as const } },
      webBookmarks: [{ id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true }],
      webBookmarkSeq: 4,
      webGestures: false,
      webPanes: false,
      aiPanels: false,
      keybinds: { clearMarks: { key: 'j' }, quickLook: { key: 'y', meta: true as const } },
    }
    saveSettings(changed, store)
    expect(Object.keys(store.data)).toEqual([SETTINGS_KEY])
    expect(SETTINGS_KEY).toBe('margin.settings.v1')
    expect(loadSettings(store)).toEqual(changed)
  })

  it('keeps the file switches when the bookmarks are garbage, and the bookmarks when the switches are', () => {
    const bm = [{ id: 'b1', name: 'App', url: 'http://localhost:8080/', locked: false }]
    expect(parseSettings(JSON.stringify({ fileOps: { rename: false }, webBookmarks: 'lots' }))).toEqual({
      ...DEFAULT_SETTINGS, fileOps: { ...DEFAULT_SETTINGS.fileOps, rename: false },
    })
    expect(parseSettings(JSON.stringify({ fileOps: 7, webBookmarks: bm }))).toEqual({ ...DEFAULT_SETTINGS, webBookmarks: bm, webBookmarkSeq: 1 })
    const mixed = [...bm, { id: 'b2', name: 'Remote', url: 'https://example.com/', locked: true }, 'junk']
    expect(parseSettings(JSON.stringify({ webBookmarks: mixed })).webBookmarks).toEqual(bm)
  })

  it('the id counter never goes below an id in use and ignores garbage', () => {
    const bm = [{ id: 'b7', name: 'App', url: 'http://localhost:8080/', locked: false }]
    expect(parseSettings(JSON.stringify({ webBookmarks: bm, webBookmarkSeq: 12 })).webBookmarkSeq).toBe(12)
    expect(parseSettings(JSON.stringify({ webBookmarks: bm, webBookmarkSeq: 3 })).webBookmarkSeq).toBe(7)
    for (const seq of ['9', -1, 1.5, 1e12, null]) expect(parseSettings(JSON.stringify({ webBookmarks: bm, webBookmarkSeq: seq })).webBookmarkSeq).toBe(7)
  })

  it('web pane gestures are on unless saved as off', () => {
    expect(parseSettings(null).webGestures).toBe(true)
    expect(parseSettings('{"webGestures": "no"}').webGestures).toBe(true)
    expect(parseSettings('{"webGestures": false}').webGestures).toBe(false)
  })

  it('web panes are allowed by default, and a saved off or a corrupt value is off', () => {
    expect(parseSettings(null).webPanes).toBe(true)
    expect(parseSettings('{"webGestures": false}').webPanes).toBe(true)
    for (const raw of ['{"webPanes": false}', '{"webPanes": "yes"}', '{"webPanes": null}']) expect(parseSettings(raw).webPanes).toBe(false)
  })

  it('the AI sees the panes by default, and a saved off or a corrupt value is off', () => {
    expect(parseSettings(null).aiPanels).toBe(true)
    expect(parseSettings('{"webGestures": false}').aiPanels).toBe(true)
    for (const raw of ['{"aiPanels": false}', '{"aiPanels": "yes"}', '{"aiPanels": null}']) expect(parseSettings(raw).aiPanels).toBe(false)
  })

  it('the preview starts at 12 px text and Fit for images and video', () => {
    expect(DEFAULT_SETTINGS.preview).toEqual({ fontSize: 12, mediaZoom: { image: 'fit', video: 'fit' } })
    expect(parseSettings(JSON.stringify({ fileOps: {} })).preview).toEqual(DEFAULT_SETTINGS.preview)
  })

  it.each([
    [{ fontSize: 20 }, 20],
    [{ fontSize: 3 }, 8],
    [{ fontSize: 400 }, 40],
    [{ fontSize: null }, 12],
    [{ fontSize: '20' }, 12],
    [{ fontSize: [] }, 12],
  ])('a saved preview %j has font size %s', (preview, size) => {
    expect(parseSettings(JSON.stringify({ preview })).preview.fontSize).toBe(size)
  })

  it('reads each media zoom on its own, clamped, and anything else is Fit', () => {
    const s = parseSettings(JSON.stringify({ preview: { mediaZoom: { image: 3, video: 'big' } } }))
    expect(s.preview.mediaZoom).toEqual({ image: 3, video: 'fit' })
    expect(parseSettings(JSON.stringify({ preview: { mediaZoom: { image: 1e6, video: 0.25 } } })).preview.mediaZoom).toEqual({ image: 32, video: 0.25 })
    for (const mediaZoom of [null, 'fit', [2, 2], { image: -1, video: null }, { image: 'fit', video: 0 }]) {
      expect(parseSettings(JSON.stringify({ preview: { mediaZoom } })).preview.mediaZoom).toEqual({ image: 'fit', video: 'fit' })
    }
    expect(parseSettings('{"preview": {"fontSize": NaN}}').preview).toEqual(DEFAULT_SETTINGS.preview)
    // JSON.parse reads 1e400 as Infinity.
    expect(parseSettings('{"preview": {"fontSize": 1e400, "mediaZoom": {"image": 1e400, "video": -1e400}}}').preview).toEqual(DEFAULT_SETTINGS.preview)
    expect(parseSettings('{"preview": "large"}').preview).toEqual(DEFAULT_SETTINGS.preview)
  })

  it('a store that throws loads the defaults', () => {
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => {} }
    expect(loadSettings(broken)).toEqual(DEFAULT_SETTINGS)
  })
})
