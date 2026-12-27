import { describe, expect, it } from 'vitest'
import {
  addBookmark, bookmarkSeq, editBookmark, MAX_BOOKMARK_NAME, MAX_BOOKMARKS, parseBookmarks, removeBookmark, setBookmarkLocked, type WebBookmark,
} from './webBookmarks'

const A: WebBookmark = { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true }
const B: WebBookmark = { id: 'b2', name: 'Docs', url: 'http://localhost:3000/', locked: false }

describe('parseBookmarks', () => {
  it.each([
    ['not a list', 'x'],
    ['null', null],
    ['an object', { b1: A }],
    ['a number', 42],
  ])('reads %s as no bookmarks', (_, v) => expect(parseBookmarks(v)).toEqual([]))

  it('keeps sound entries and drops each bad one on its own', () => {
    const saved = [
      A,
      null,
      'b3',
      [A],
      { ...B, id: 7 },
      { ...B, id: 'b0' },
      { ...B, id: 'x1' },
      { ...B, id: '__proto__' },
      { ...B, id: 'b1' },
      { ...B, id: 'b4', name: '' },
      { ...B, id: 'b5', name: '   ' },
      { ...B, id: 'b6', name: 'x'.repeat(MAX_BOOKMARK_NAME + 1) },
      { ...B, id: 'b7', name: 'a\nb' },
      { ...B, id: 'b8', name: 3 },
      { ...B, id: 'b9', url: 'https://example.com/' },
      { ...B, id: 'b10', url: 'http://127.0.0.1@evil.example/' },
      { ...B, id: 'b11', url: 'file:///etc/passwd' },
      { ...B, id: 'b12', url: 42 },
      { ...B, id: 'b13', url: A.url },
      { ...B, id: 'b14', name: '  Docs  ', locked: 'yes' },
    ]
    expect(parseBookmarks(saved)).toEqual([A, { ...B, id: 'b14', locked: false }])
  })

  it('stores the normalized address', () => {
    expect(parseBookmarks([{ ...B, url: 'http://localhost:3000' }])[0].url).toBe('http://localhost:3000/')
  })

  it('keeps at most the cap', () => {
    const many = Array.from({ length: MAX_BOOKMARKS + 5 }, (_, i) => ({ id: `b${i + 1}`, name: `n${i}`, url: `http://localhost:${i + 1}/`, locked: false }))
    expect(parseBookmarks(many)).toHaveLength(MAX_BOOKMARKS)
  })
})

describe('bookmark list edits', () => {
  it('adds with the next id and the normalized address', () => {
    const r = addBookmark([A], { name: ' Docs ', url: 'http://localhost:3000' }, 1)
    expect(r).toEqual({ ok: true, id: 'b2', seq: 2, list: [A, { id: 'b2', name: 'Docs', url: 'http://localhost:3000/', locked: false }] })
    expect(bookmarkSeq([], 0)).toBe(0)
    expect(bookmarkSeq([{ ...A, id: 'b9' }, B], 3)).toBe(9)
  })

  it('never gives out a removed id again', () => {
    const added = addBookmark([A, B], { name: 'Third', url: 'http://localhost:4000/' }, 2)
    if (!added.ok) throw new Error(added.reason)
    expect(added.id).toBe('b3')
    const after = removeBookmark(added.list, 'b3')
    const again = addBookmark(after, { name: 'Fourth', url: 'http://localhost:5000/' }, added.seq)
    expect(again).toMatchObject({ ok: true, id: 'b4', seq: 4 })
  })

  it.each([
    ['an address outside the allowlist', { name: 'x', url: 'https://example.com/' }, /only pages on this Mac/],
    ['a local name in front of another host', { name: 'x', url: 'http://localhost@evil.example/' }, /only pages on this Mac/],
    ['an address with a user name', { name: 'x', url: 'http://me@localhost:3000/' }, /name and password/],
    ['an address with spaces around it', { name: 'x', url: ' http://localhost:3000/ ' }, /space/],
    ['an empty name', { name: ' ', url: 'http://localhost:1/' }, /name/],
    ['an address another bookmark has', { name: 'x', url: 'http://127.0.0.1:8080' }, /"Dashboard" already opens/],
  ])('refuses %s', (_, input, reason) => {
    const r = addBookmark([A], input, 1)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(reason)
  })

  it('refuses one past the cap', () => {
    const full = Array.from({ length: MAX_BOOKMARKS }, (_, i) => ({ ...B, id: `b${i + 1}`, url: `http://localhost:${i + 1}/` }))
    expect(addBookmark(full, { name: 'x', url: 'http://localhost:9999/' }, MAX_BOOKMARKS).ok).toBe(false)
    expect(addBookmark([], { name: 'x', url: 'http://localhost:9999/' }, 999_999_999).ok).toBe(false)
  })

  it('edits name and address, keeps the lock, and may keep its own address', () => {
    expect(editBookmark([A, B], 'b1', { name: 'Board', url: A.url })).toEqual({ ok: true, id: 'b1', list: [{ ...A, name: 'Board' }, B] })
    expect(editBookmark([A, B], 'b1', { name: 'Board', url: B.url }).ok).toBe(false)
    expect(editBookmark([A, B], 'b1', { name: 'Board', url: 'data:text/html,x' }).ok).toBe(false)
    expect(editBookmark([A], 'b9', { name: 'x', url: 'http://localhost:1/' }).ok).toBe(false)
  })

  it('removes and locks one bookmark only', () => {
    expect(removeBookmark([A, B], 'b1')).toEqual([B])
    expect(setBookmarkLocked([A, B], 'b2', true)).toEqual([A, { ...B, locked: true }])
    expect(setBookmarkLocked([A, B], 'b1', false)).toEqual([{ ...A, locked: false }, B])
  })
})
