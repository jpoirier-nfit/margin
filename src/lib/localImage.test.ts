import { beforeEach, describe, expect, it, vi } from 'vitest'

/** path as written -> canonical path; a missing key is a missing file. */
const disk = vi.hoisted(() => new Map<string, string>())
const api = vi.hoisted(() => ({
  canonicalize: vi.fn(async (p: string) => {
    const real = disk.get(p)
    if (!real) throw new Error('No such file or directory')
    return real
  }),
  allowMedia: vi.fn(async (p: string) => disk.get(p) ?? p),
  assetUrl: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}))
vi.mock('./api', () => ({ api }))

import { localImageUrl } from './localImage'

const ROOT = '/work/proj'
const FROM = '/work/proj/docs/guide.md'
const asset = (p: string) => `asset://localhost/${encodeURIComponent(p)}`

beforeEach(() => {
  vi.clearAllMocks()
  disk.clear()
  for (const p of ['/work/proj/docs/a.png', '/work/proj/other/image (1).png', '/work/proj/b.png', '/etc/x.png'])
    disk.set(p, p)
})

describe('a local Markdown image', () => {
  it('in the same folder loads through the asset protocol', async () => {
    expect(await localImageUrl('a.png', FROM, ROOT)).toBe(asset('/work/proj/docs/a.png'))
    expect(api.allowMedia).toHaveBeenCalledWith('/work/proj/docs/a.png')
  })

  it('in a sibling folder, with a space and parentheses (as remark encodes it), loads', async () => {
    expect(await localImageUrl('../other/image%20(1).png', FROM, ROOT)).toBe(asset('/work/proj/other/image (1).png'))
  })

  it.each([
    ['../../../etc/x.png'],
    ['/etc/x.png'],
    ['%2e%2e/%2e%2e/%2e%2e/etc/x.png'],
    ['file:///etc/x.png'],
  ])('%s leaves the open folder and never loads or enters the asset scope', async (src) => {
    expect(await localImageUrl(src, FROM, ROOT)).toBeNull()
    expect(api.allowMedia).not.toHaveBeenCalled()
  })

  it('a symlink inside the folder that points outside it does not load', async () => {
    disk.set('/work/proj/docs/link.png', '/etc/x.png')
    expect(await localImageUrl('link.png', FROM, ROOT)).toBeNull()
    expect(api.allowMedia).not.toHaveBeenCalled()
  })

  it('a folder whose name starts like the root is outside it', async () => {
    disk.set('/work/project/x.png', '/work/project/x.png')
    expect(await localImageUrl('../../project/x.png', FROM, ROOT)).toBeNull()
  })

  it('does not load when allowMedia names a path outside the folder', async () => {
    api.allowMedia.mockResolvedValueOnce('/etc/x.png')
    expect(await localImageUrl('a.png', FROM, ROOT)).toBeNull()
  })

  it('does not load when missing, refused as media, or with no root or file location', async () => {
    expect(await localImageUrl('gone.png', FROM, ROOT)).toBeNull()
    api.allowMedia.mockRejectedValueOnce(new Error('not an image'))
    expect(await localImageUrl('a.png', FROM, ROOT)).toBeNull()
    expect(await localImageUrl('a.png', FROM, null)).toBeNull()
    expect(await localImageUrl('a.png', null, ROOT)).toBeNull()
    expect(await localImageUrl(undefined, FROM, ROOT)).toBeNull()
  })
})
