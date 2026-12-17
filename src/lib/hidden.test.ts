import { describe, expect, it } from 'vitest'
import {
  defaultHidden, hiddenNote, parseHidden, sameSpec, toSpec, withCategory, withCustom,
} from './hidden'

describe('parseHidden', () => {
  it('uses the defaults when nothing is stored', () => {
    expect(parseHidden(null)).toEqual(defaultHidden())
    expect(defaultHidden().categories).toEqual({ macos: true, windows: true, swap: true, caches: true, logs: false })
  })

  it('falls back to the defaults for corrupt or wrongly shaped values', () => {
    for (const raw of ['{not json', 'null', '[]', '"x"', '42']) expect(parseHidden(raw)).toEqual(defaultHidden())
  })

  it('keeps valid fields and replaces invalid ones one by one', () => {
    const s = parseHidden(JSON.stringify({ categories: { macos: false, logs: true, swap: 'yes', bogus: true }, custom: 7 }))
    expect(s.categories).toEqual({ macos: false, windows: true, swap: true, caches: true, logs: true })
    expect(s.custom).toBe('')
  })

  it('round-trips saved settings and caps the custom text', () => {
    const saved = withCustom(withCategory(defaultHidden(), 'logs', true), '*.orig\nscratch/')
    expect(parseHidden(JSON.stringify(saved))).toEqual(saved)
    expect(parseHidden(JSON.stringify({ custom: 'x'.repeat(10_000) })).custom).toHaveLength(4000)
  })
})

describe('toggle logic', () => {
  it('toggles a known category and ignores an unknown one', () => {
    const s = defaultHidden()
    expect(withCategory(s, 'logs', true).categories.logs).toBe(true)
    expect(withCategory(s, 'macos', false).categories.macos).toBe(false)
    expect(withCategory(s, 'nope', true)).toBe(s)
  })

  it('sends only enabled categories and trimmed non-blank custom lines', () => {
    const s = withCustom(withCategory(defaultHidden(), 'windows', false), ' *.orig \n\n  \nscratch/\n')
    expect(toSpec(s)).toEqual({ categories: ['macos', 'swap', 'caches'], custom: ['*.orig', 'scratch/'] })
  })

  it('compares specs by value', () => {
    expect(sameSpec(toSpec(defaultHidden()), toSpec(defaultHidden()))).toBe(true)
    expect(sameSpec(toSpec(defaultHidden()), toSpec(withCategory(defaultHidden(), 'logs', true)))).toBe(false)
  })
})

describe('hiddenNote', () => {
  it('is empty for no hidden files and changes wording when revealed', () => {
    expect(hiddenNote(0, false)).toBeNull()
    expect(hiddenNote(12, false)).toBe('12 hidden. Show them')
    expect(hiddenNote(12, true)).toBe('Showing 12 hidden. Hide them again')
  })
})
