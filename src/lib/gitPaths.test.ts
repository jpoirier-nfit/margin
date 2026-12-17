import { describe, expect, it } from 'vitest'
import { touchesGitDir } from './gitPaths'

describe('touchesGitDir', () => {
  it('is true when any path is inside .git', () => {
    expect(touchesGitDir(['/r/src/a.ts', '/r/.git/refs/heads/main'])).toBe(true)
    expect(touchesGitDir(['/r/.git/FETCH_HEAD'])).toBe(true)
  })

  it('is false for working tree edits, including files named like .git', () => {
    expect(touchesGitDir(['/r/src/a.ts', '/r/.gitignore', '/r/docs/.github/x.md'])).toBe(false)
    expect(touchesGitDir([])).toBe(false)
  })
})
