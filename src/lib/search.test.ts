import { describe, expect, it } from 'vitest'
import { ancestorDirs, limitNote, moveIndex, parentOf, splitByByteRange, wantsContents, wantsNames } from './search'

describe('moveIndex', () => {
  it('stops at both ends and tolerates an empty list', () => {
    expect(moveIndex(0, -1, 5)).toBe(0)
    expect(moveIndex(4, 1, 5)).toBe(4)
    expect(moveIndex(1, 1, 5)).toBe(2)
    expect(moveIndex(3, 1, 0)).toBe(0)
  })
})

describe('splitByByteRange', () => {
  it('splits ascii text', () => {
    expect(splitByByteRange('let needle = 1;', 4, 10)).toEqual(['let ', 'needle', ' = 1;'])
  })
  it('treats offsets as utf-8 bytes, not characters', () => {
    expect(splitByByteRange('é needle', 3, 9)).toEqual(['é ', 'needle', ''])
  })
  it('clamps offsets that run past the text', () => {
    expect(splitByByteRange('abc', 2, 99)).toEqual(['ab', 'c', ''])
    expect(splitByByteRange('abc', 99, 120)).toEqual(['abc', '', ''])
  })
})

describe('ancestorDirs', () => {
  it('lists directories from the root down, optionally including the path itself', () => {
    expect(ancestorDirs('/r', '/r/a/b/c.ts', false)).toEqual(['/r/a', '/r/a/b'])
    expect(ancestorDirs('/r', '/r/a/b', true)).toEqual(['/r/a', '/r/a/b'])
  })
  it('returns nothing for a path outside the root or a top-level file', () => {
    expect(ancestorDirs('/r', '/other/a.ts', false)).toEqual([])
    expect(ancestorDirs('/r', '/r/a.ts', false)).toEqual([])
  })
})

describe('mode and notes', () => {
  it('maps modes to the searches they run', () => {
    expect([wantsNames('names'), wantsContents('names')]).toEqual([true, false])
    expect([wantsNames('contents'), wantsContents('contents')]).toEqual([false, true])
    expect([wantsNames('both'), wantsContents('both')]).toEqual([true, true])
  })
  it('notes the limit only when a group is full', () => {
    expect(limitNote(300, 300)).toBe('showing first 300')
    expect(limitNote(299, 300)).toBeNull()
  })
  it('finds the parent folder of a relative path', () => {
    expect(parentOf('src/a/b.ts')).toBe('src/a')
    expect(parentOf('b.ts')).toBe('')
  })
})
