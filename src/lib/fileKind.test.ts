import { describe, expect, it } from 'vitest'
import { canHighlight, extOf, formatSize, HIGHLIGHT_MAX_CHARS, isNote, isPdfDump, kindOf, parseCsv, timeAgo, typeLabel } from './fileKind'

describe('kindOf', () => {
  it.each([
    ['/a/b/photo.PNG', 'image'],
    ['/a/clip.mov', 'video'],
    ['/a/README.md', 'markdown'],
    ['/a/data.tsv', 'csv'],
    ['/a/main.tf', 'text'],
    ['/a/Dockerfile', 'text'],
    ['/a/archive.zip', 'other'],
  ])('%s -> %s', (path, kind) => expect(kindOf(path)).toBe(kind))

  it('treats a dotfile as its own name, not an extension', () => {
    expect(extOf('/a/.gitignore')).toBe('.gitignore')
  })
})

describe('typeLabel', () => {
  it.each([
    ['photo.PNG', 'png'],
    ['archive.tar.gz', 'gz'],
    ['5698e7a4b3554', ''],
    ['.gitignore', ''],
    ['Makefile', ''],
  ])('%s -> %j', (name, label) => expect(typeLabel(name)).toBe(label))
})

describe('isNote', () => {
  it.each([
    ['/a/todo.md', true],
    ['/a/LOG.TXT', true],
    ['/a/main.rs', false],
    ['/a/notes', false],
    ['/a/.md', false],
  ])('%s -> %s', (path, expected) => expect(isNote(path)).toBe(expected))
})

describe('parseCsv', () => {
  it('handles quoted delimiters, escaped quotes and CRLF', () => {
    expect(parseCsv('a,"b,1","c ""q"""\r\nx,y,z\n', ',')).toEqual([
      ['a', 'b,1', 'c "q"'],
      ['x', 'y', 'z'],
    ])
  })
})

describe('formatting', () => {
  it('formats sizes', () => {
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(1536)).toBe('1.5 KB')
  })
  it('formats ages', () => {
    expect(timeAgo(1000 - 90, 1000 * 1000)).toBe('1m ago')
    expect(timeAgo(1000 - 7200, 1000 * 1000)).toBe('2h ago')
  })
})

describe('isPdfDump', () => {
  it.each([
    ['00000000  25 50 44 46 2d                                   |%PDF-|\n', true],
    ['00000000  3c 68 74 6d 6c 3e                                |<html>|\n', false],
    ['00000000  20 25 50 44 46 2d                                | %PDF-|\n', false],
    ['', false],
  ])('%j -> %s', (dump, want) => expect(isPdfDump(dump)).toBe(want))
})

describe('canHighlight', () => {
  it('highlights up to the limit and not beyond', () => {
    expect(canHighlight(0)).toBe(true)
    expect(canHighlight(HIGHLIGHT_MAX_CHARS)).toBe(true)
    expect(canHighlight(HIGHLIGHT_MAX_CHARS + 1)).toBe(false)
  })
})
