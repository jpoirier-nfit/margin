import { describe, expect, it } from 'vitest'
import { touchesGitDirOf } from './gitPaths'

describe('touchesGitDirOf', () => {
  it('is true when any path is inside the repo own .git', () => {
    expect(touchesGitDirOf('/r', ['/r/src/a.ts', '/r/.git/refs/heads/main'])).toBe(true)
    expect(touchesGitDirOf('/r', ['/r/.git/FETCH_HEAD'])).toBe(true)
  })

  it('is false for working tree edits, files named like .git and another repo', () => {
    expect(touchesGitDirOf('/r', ['/r/src/a.ts', '/r/.gitignore', '/r/docs/.github/x.md'])).toBe(false)
    expect(touchesGitDirOf('/r', ['/other/.git/HEAD', '/r/sub/.git/HEAD'])).toBe(false)
    expect(touchesGitDirOf('/r', [])).toBe(false)
  })
})
