import { describe, expect, it } from 'vitest'
import { pathParts } from './pathParts'

describe('pathParts', () => {
  it('gives each part the path up to it; every part but the last is a folder', () => {
    expect(pathParts('/u/me/dev/plan.md', '/u/me/dev')).toEqual([
      { name: 'u', path: '/u', inTree: false, isDir: true },
      { name: 'me', path: '/u/me', inTree: false, isDir: true },
      { name: 'dev', path: '/u/me/dev', inTree: true, isDir: true },
      { name: 'plan.md', path: '/u/me/dev/plan.md', inTree: true, isDir: false },
    ])
  })

  it('reveals only the open folder and what is under it, not a folder that merely shares its prefix', () => {
    const parts = pathParts('/u/me/devx/a.md', '/u/me/dev')
    expect(parts.map((p) => p.inTree)).toEqual([false, false, false, false])
  })

  it('reveals nothing without an open folder, and everything under the filesystem root', () => {
    expect(pathParts('/u/a.md', null).some((p) => p.inTree)).toBe(false)
    expect(pathParts('/u/a.md', '/').map((p) => p.inTree)).toEqual([true, true])
  })

  it('drops . and .. parts, and a path with .. reveals nothing', () => {
    const parts = pathParts('/u/dev/../etc/./x', '/u/dev')
    expect(parts.map((p) => p.name)).toEqual(['u', 'dev', 'etc', 'x'])
    expect(parts.some((p) => p.inTree)).toBe(false)
    expect(pathParts('/u/dev/./a.md', '/u/dev').map((p) => p.inTree)).toEqual([false, true, true])
  })

  it('ignores repeated or trailing slashes', () => {
    expect(pathParts('/u//me/', '/u').map((p) => p.path)).toEqual(['/u', '/u/me'])
  })
})
