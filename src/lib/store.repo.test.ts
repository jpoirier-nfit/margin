import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  gitRepoRoot: vi.fn(),
  gitReposUnder: vi.fn(),
  gitCancelRepoScan: vi.fn(async () => {}),
  gitStatus: vi.fn(async (_repo: string): Promise<Record<string, string>> => ({})),
  canonicalize: vi.fn(async (p: string) => p),
  listDir: vi.fn(async () => []),
  watchRoot: vi.fn(async () => {}),
  stat: vi.fn(async () => ({})),
}))
vi.mock('./api', () => ({ api }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

const store = await import('./store')
const { forgetRepoBoundaries } = await import('./repoSelect')
const { repoCache } = await import('./gitCache')

const ROOT = '/dev'
const REPOS: Record<string, string> = { '/dev/a': '/dev/a', '/dev/b': '/dev/b' }

/** Finds the repo like the backend: the longest repo path that holds the given path. */
function findRepo(path: string): string | null {
  const hit = Object.keys(REPOS).find((r) => path === r || path.startsWith(`${r}/`))
  return hit ?? null
}

const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(async () => {
  // Drop the last test's selection first, so setRoot does not restore it and start a status read for it.
  store.select(null)
  await settle()
  forgetRepoBoundaries()
  repoCache.clear()
  api.gitRepoRoot.mockReset().mockImplementation(async (p: string) => findRepo(p))
  api.gitReposUnder.mockReset().mockResolvedValue({ repos: [{ path: '/dev/a', name: 'a' }], truncated: false })
  api.gitStatus.mockReset().mockResolvedValue({})
  await store.setRoot(ROOT)
  store.select(null)
  await settle()
})

describe('the repository git reads', () => {
  it('is the root repo when nothing is selected, and none when the root holds repos but is not one', async () => {
    expect(store.getApp().repo).toBeNull()
    expect(store.getApp().repoAnchor).toBe(ROOT)
  })

  it('lists the repositories under a root that is not in a repo', async () => {
    expect(api.gitReposUnder).toHaveBeenCalledWith(ROOT)
    expect(store.getApp().scan?.repos.map((r) => r.name)).toEqual(['a'])
  })

  it('follows a file selected inside a repo, and reads status from that repo', async () => {
    store.select('/dev/a/src/x.ts')
    await settle()
    expect(store.getApp().repo).toBe('/dev/a')
    expect(api.gitStatus).toHaveBeenCalledWith('/dev/a')
    expect(store.getApp().scan).toBeNull()
  })

  it('switches from one repo to another when the selection moves', async () => {
    store.select('/dev/a/src/x.ts')
    await settle()
    store.select('/dev/b/lib/y.ts')
    await settle()
    expect(store.getApp().repo).toBe('/dev/b')
    expect(api.gitStatus).toHaveBeenLastCalledWith('/dev/b')
  })

  it('keeps the repo, and asks nothing new, for another file in the same repo', async () => {
    store.select('/dev/a/src/x.ts')
    await settle()
    const calls = api.gitStatus.mock.calls.length
    store.select('/dev/a/src/z.ts')
    await settle()
    expect(store.getApp().repo).toBe('/dev/a')
    expect(api.gitStatus.mock.calls.length).toBe(calls)
  })

  it('shows a repo status from memory when switching back, and reads again after a change in it', async () => {
    api.gitStatus.mockImplementation(async (r: string) => ({ [`${r}/x`]: 'new' }))
    store.select('/dev/a/x')
    await settle()
    store.select('/dev/b/x')
    await settle()
    const calls = api.gitStatus.mock.calls.length
    store.select('/dev/a/x')
    await settle()
    expect(store.getApp().git).toEqual({ '/dev/a/x': 'new' })
    expect(api.gitStatus.mock.calls.length).toBe(calls)
    store.onFsChanged(['/dev/a/y'])
    await settle()
    expect(api.gitStatus.mock.calls.length).toBe(calls + 1)
  })

  it('does not read status again for a change in a different repo', async () => {
    store.select('/dev/a/x')
    await settle()
    const calls = api.gitStatus.mock.calls.length
    store.onFsChanged(['/dev/b/y'])
    await settle()
    expect(api.gitStatus.mock.calls.length).toBe(calls)
  })

  it('has no repo for a folder outside any repo, without an error', async () => {
    store.select('/dev/a/src/x.ts')
    await settle()
    store.select('/dev/plain')
    await settle()
    expect(store.getApp().repo).toBeNull()
    expect(store.getApp().repoAnchor).toBe('/dev/plain')
    expect(store.getApp().error).toBeNull()
  })

  it('looks a path up once and answers the same path from memory', async () => {
    store.select('/dev/a/src/x.ts')
    await settle()
    store.select('/dev/b/y.ts')
    await settle()
    const asked = api.gitRepoRoot.mock.calls.length
    store.select('/dev/a/src/x.ts')
    await settle()
    expect(store.getApp().repo).toBe('/dev/a')
    expect(api.gitRepoRoot.mock.calls.length).toBe(asked)
  })

  it('looks again after a .git appears or disappears', async () => {
    store.select('/dev/plain/x.ts')
    await settle()
    expect(store.getApp().repo).toBeNull()
    REPOS['/dev/plain'] = '/dev/plain'
    store.onFsChanged(['/dev/plain/.git'])
    await settle()
    expect(store.getApp().repo).toBe('/dev/plain')
    delete REPOS['/dev/plain']
  })

  it('ignores a selection outside the root', async () => {
    store.select('/elsewhere/x.ts')
    await settle()
    expect(store.getApp().repoAnchor).toBe(ROOT)
  })
})

describe('touchesRepo', () => {
  it('is true only for changes inside the repo, or for a batch cut at the cap', () => {
    expect(store.touchesRepo('/dev/a', ['/dev/a/x'])).toBe(true)
    expect(store.touchesRepo('/dev/a', ['/dev/b/x', '/dev/ab/x'])).toBe(false)
    expect(store.touchesRepo('/dev/a', Array.from({ length: 500 }, (_, i) => `/dev/b/${i}`))).toBe(true)
    expect(store.touchesRepo(null, ['/dev/a/x'])).toBe(false)
  })
})
