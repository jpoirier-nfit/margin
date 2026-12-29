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
  it('gives the changed lines as ranges and the removed text where it was', async () => {
    const { compareLooks, lookOf } = await start()
    const diff = (a: string, b: string) => compareLooks(lookOf(a)!, lookOf(b)!)
    expect(diff('a\nb', 'a\nb')).toBeNull()
    expect(diff('a\nb\nc\nd\ne', 'a\nX\nY\nc\ne')).toEqual({
      ranges: [{ start: 2, end: 3 }], cuts: [{ line: 2, lines: 1, text: 'b' }, { line: 5, lines: 1, text: 'd' }], added: 2, removed: 2,
    })
    expect(diff('a\nb', 'a')).toEqual({ ranges: [], cuts: [{ line: 2, lines: 1, text: 'b' }], added: 0, removed: 1 })
    expect(diff('b', 'a\nb')).toEqual({ ranges: [{ start: 1, end: 1 }], cuts: [], added: 1, removed: 0 })
  })

  it('marks the whole changed stretch when it is too large to line up', async () => {
    const { compareLooks, lookOf } = await start()
    const many = (p: string) => Array.from({ length: 3000 }, (_, i) => `${p}${i}`).join('\n')
    expect(compareLooks(lookOf(`top\n${many('a')}`)!, lookOf(`top\n${many('b')}`)!)).toMatchObject({
      ranges: [{ start: 2, end: 3001 }], cuts: [{ line: 2, lines: 3000 }], added: 3000, removed: 3000,
    })
  })
})

describe('changeLines', () => {
  it('counts replaced text once and a removal on its own, in file order', async () => {
    const { changeLines, compareLooks, lookOf } = await start()
    // b became X, d was removed, f is new.
    expect(changeLines(compareLooks(lookOf('a\nb\nc\nd\ne')!, lookOf('a\nX\nc\ne\nf')!)!)).toEqual([2, 4, 5])
  })
})

describe('isMostlyNew', () => {
  it('is true above half of the lines, not at half, and leaves blank lines out', async () => {
    const { compareLooks, isMostlyNew, lookOf } = await start()
    const mostly = (a: string, b: string) => isMostlyNew(compareLooks(lookOf(a)!, lookOf(b)!)!, lookOf(b)!)
    expect(mostly('a\nb\nc\nd', 'A\nB\nc\nd')).toBe(false)
    expect(mostly('a\nb\nc\nd', 'A\nB\nC\nd')).toBe(true)
    expect(mostly('a\n\nb\n\n', 'A\n\nB\n\n')).toBe(true)
    expect(mostly('a\nb\nc\nd', 'a')).toBe(false)
  })
})

describe('removedTitle', () => {
  it('shows the text, shortens a long one and says when the text is not known', async () => {
    const { removedTitle } = await start()
    expect(removedTitle({ line: 1, lines: 1, text: 'b' })).toBe('Removed:\nb')
    const long = removedTitle({ line: 1, lines: 50, text: Array(50).fill('x').join('\n') })
    expect(long).toContain('20 more lines')
    expect(long.split('\n')).toHaveLength(32)
    expect(removedTitle({ line: 1, lines: 2, text: null })).toBe('2 lines removed. Their text is not kept after Margin closes.')
  })
})

describe('recordOwnSave', () => {
  it('takes in only the lines the owner changed, also inside a marked stretch', async () => {
    const m = await start()
    m.setSeen('/r/n.md', m.lookOf('a\nb')!)
    // Added since: x, y, z. The owner then edits y.
    m.recordOwnSave('/r/n.md', 'a\nx\ny\nz\nb', 'a\nx\nmine\nz\nb')
    expect(m.compareLooks(m.seenLook('/r/n.md')!, m.lookOf('a\nx\nmine\nz\nb')!)).toMatchObject({
      ranges: [{ start: 2, end: 2 }, { start: 4, end: 4 }], cuts: [],
    })
  })
})

describe('the saved looks', () => {
  it('outlast a restart and never hold the text', async () => {
    const first = await start()
    first.setSeen('/r/.env', first.lookOf('PASSWORD=hunter2')!)
    expect([...saved.values()].join()).not.toContain('hunter2')
    const next = await start()
    const seen = next.seenLook('/r/.env')!
    expect(seen.hashes).toEqual(next.lookOf('PASSWORD=hunter2')!.hashes)
    expect(next.compareLooks(seen, next.lookOf('')!)?.cuts).toEqual([{ line: 1, lines: 1, text: null }])
    expect(next.seenLook('/r/other')).toBeNull()
  })

  it('drop the oldest files past the line budget and skip a file that is too long', async () => {
    const m = await start()
    expect(m.lookOf('\n'.repeat(m.MAX_LINES))).toBeNull()
    const big = m.lookOf('\n'.repeat(m.MAX_LINES - 1))!
    const fits = Math.floor(m.TOTAL_LINES / m.MAX_LINES)
    for (let i = 0; i <= fits; i++) m.setSeen(`/r/${i}`, big)
    expect(m.seenLook('/r/0')).toBeNull()
    expect(m.seenLook(`/r/${fits}`)).toEqual(big)
  })

  it('ignore a damaged value', async () => {
    saved.set('margin.looks.v1', '[["/r/a"],7,["/r/b","1 2"]]')
    const m = await start()
    expect(m.seenLook('/r/a')).toBeNull()
    expect(m.seenLook('/r/b')?.hashes).toEqual(['1', '2'])
    saved.set('margin.looks.v1', '{oops')
    expect((await start()).seenLook('/r/b')).toBeNull()
  })
})
