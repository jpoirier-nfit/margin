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
    const changed = { fileOps: { ...DEFAULT_SETTINGS.fileOps, rename: false } }
    saveSettings(changed, store)
    expect(Object.keys(store.data)).toEqual([SETTINGS_KEY])
    expect(SETTINGS_KEY).toBe('margin.settings.v1')
    expect(loadSettings(store)).toEqual(changed)
  })

  it('a store that throws loads the defaults', () => {
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => {} }
    expect(loadSettings(broken)).toEqual(DEFAULT_SETTINGS)
  })
})
