import { describe, expect, it } from 'vitest'
import { parseUnifiedDiff, toSideBySide } from './diff'

const SAMPLE = `diff --git a/a.ts b/a.ts
index 111..222 100644
--- a/a.ts
+++ b/a.ts
@@ -1,4 +1,5 @@ function x() {
 one
-two
-three
+TWO
+THREE
+extra
 four
@@ -20,2 +21,2 @@
 keep
-old
\\ No newline at end of file
+new
`

describe('parseUnifiedDiff', () => {
  it('numbers lines from each hunk header', () => {
    const d = parseUnifiedDiff(SAMPLE)
    expect(d.binary).toBe(false)
    expect(d.hunks).toHaveLength(2)
    expect(d.hunks[0].header).toBe('@@ -1,4 +1,5 @@ function x() {')
    expect(d.hunks[0].lines[0]).toEqual({ kind: 'ctx', text: 'one', oldNo: 1, newNo: 1 })
    expect(d.hunks[0].lines[1]).toEqual({ kind: 'del', text: 'two', oldNo: 2, newNo: null })
    expect(d.hunks[0].lines[3]).toEqual({ kind: 'add', text: 'TWO', oldNo: null, newNo: 2 })
    expect(d.hunks[0].lines[6]).toEqual({ kind: 'ctx', text: 'four', oldNo: 4, newNo: 5 })
    expect(d.hunks[1].lines[0].oldNo).toBe(20)
    expect(d.hunks[1].lines[0].newNo).toBe(21)
  })

  it('ignores the no-newline marker', () => {
    const d = parseUnifiedDiff(SAMPLE)
    expect(d.hunks[1].lines.map((l) => l.kind)).toEqual(['ctx', 'del', 'add'])
  })

  it('treats a line that looks like a file header inside a hunk as content', () => {
    const d = parseUnifiedDiff('@@ -1,2 +1,1 @@\n--- not a header\n+x\n')
    expect(d.hunks[0].lines[0]).toMatchObject({ kind: 'del', text: '-- not a header' })
  })

  it('flags binary diffs', () => {
    expect(parseUnifiedDiff('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n')).toEqual({
      hunks: [],
      binary: true,
    })
  })

  it('returns no hunks for empty text', () => {
    expect(parseUnifiedDiff('')).toEqual({ hunks: [], binary: false })
  })

  it('treats a blank line inside a hunk as context', () => {
    const d = parseUnifiedDiff('@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n')
    expect(d.hunks[0].lines[1]).toMatchObject({ kind: 'ctx', text: '' })
  })
})

describe('toSideBySide', () => {
  it('pairs removed and added lines and pads the shorter side', () => {
    const rows = toSideBySide(parseUnifiedDiff(SAMPLE).hunks[0])
    expect(rows.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ['one', 'one'],
      ['two', 'TWO'],
      ['three', 'THREE'],
      [null, 'extra'],
      ['four', 'four'],
    ])
  })

  it('puts a pure deletion on the left only', () => {
    const rows = toSideBySide(parseUnifiedDiff('@@ -1,2 +1,1 @@\n a\n-b\n').hunks[0])
    expect(rows[1]).toMatchObject({ right: null })
    expect(rows[1].left?.text).toBe('b')
  })
})
