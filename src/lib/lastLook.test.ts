import { beforeEach, describe, expect, it, vi } from 'vitest'

const saved = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
})

/** The module as a fresh start of the app loads it. */
const start = async () => {
  vi.resetModules()
  return import('./lastLook')
}
beforeEach(() => saved.clear())

describe('compareLooks', () => {
  it('gives the changed lines as ranges and the places where lines were only removed', async () => {
    const { compareLooks, lookOf } = await start()
    const diff = (a: string, b: string) => compareLooks(lookOf(a)!, lookOf(b)!)
    expect(diff('a\nb', 'a\nb')).toBeNull()
    expect(diff('a\nb\nc\nd\ne', 'a\nX\nY\nc\ne')).toEqual({ ranges: [{ start: 2, end: 3 }], cuts: [5], added: 2, removed: 2 })
    expect(diff('a\nb', 'a')).toEqual({ ranges: [], cuts: [2], added: 0, removed: 1 })
    expect(diff('b', 'a\nb')).toEqual({ ranges: [{ start: 1, end: 1 }], cuts: [], added: 1, removed: 0 })
  })

  it('marks the whole changed stretch when it is too large to line up', async () => {
    const { compareLooks, lookOf } = await start()
    const many = (p: string) => Array.from({ length: 3000 }, (_, i) => `${p}${i}`).join('\n')
    expect(compareLooks(lookOf(`top\n${many('a')}`)!, lookOf(`top\n${many('b')}`)!)).toEqual({ ranges: [{ start: 2, end: 3001 }], cuts: [], added: 3000, removed: 3000 })
  })
})

describe('the saved looks', () => {
  it('outlast a restart and never hold the text', async () => {
    const first = await start()
    first.recordLook('/r/.env', first.lookOf('PASSWORD=hunter2')!)
    expect([...saved.values()].join()).not.toContain('hunter2')
    const next = await start()
    expect(next.lastLook('/r/.env')).toEqual(next.lookOf('PASSWORD=hunter2'))
    expect(next.lastLook('/r/other')).toBeNull()
  })

  it('drop the oldest files past the line budget and skip a file that is too long', async () => {
    const m = await start()
    expect(m.lookOf('\n'.repeat(m.MAX_LINES))).toBeNull()
    const big = m.lookOf('\n'.repeat(m.MAX_LINES - 1))!
    const fits = Math.floor(m.TOTAL_LINES / m.MAX_LINES)
    for (let i = 0; i <= fits; i++) m.recordLook(`/r/${i}`, big)
    expect(m.lastLook('/r/0')).toBeNull()
    expect(m.lastLook(`/r/${fits}`)).toEqual(big)
  })

  it('ignore a damaged value', async () => {
    saved.set('margin.looks.v1', '[["/r/a"],7,["/r/b","1 2"]]')
    const m = await start()
    expect(m.lastLook('/r/a')).toBeNull()
    expect(m.lastLook('/r/b')).toEqual(['1', '2'])
    saved.set('margin.looks.v1', '{oops')
    expect((await start()).lastLook('/r/b')).toBeNull()
  })
})
