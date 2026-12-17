import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  repo: null as string | null,
  compares: [] as { repo: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[],
  refreshGit: vi.fn(),
}))

vi.mock('./api', () => ({
  api: {
    gitFingerprint: async () => 'fp',
    gitInfo: async () => ({
      is_repo: true, head_sha: 'abc', head_label: 'main', current: 'main', default_branch: 'main',
      branches: [], tags: [], remotes: [], remote_urls: [], last_fetch: null,
    }),
    gitCompare: (repo: string) =>
      new Promise((resolve, reject) => h.compares.push({ repo, resolve, reject })),
  },
}))

vi.mock('./store', () => ({
  getApp: () => ({ repo: h.repo, root: h.repo, changed: [] }),
  openFile: () => undefined,
  refreshGit: h.refreshGit,
  touchesRepo: () => false,
  useApp: () => ({ repo: h.repo }),
}))

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})

const list = (path: string) => ({ files: [{ path, old_path: null, status: 'modified', added: 1, removed: 0 }] })

type G = typeof import('./gitStore')
type C = typeof import('./gitCache')
let g: G
let cache: C

beforeEach(async () => {
  storage.clear()
  h.compares.length = 0
  h.refreshGit.mockClear()
  vi.resetModules()
  g = await import('./gitStore')
  cache = await import('./gitCache')
})

async function openRepo(repo: string) {
  h.repo = repo
  await g.refreshInfo()
}

describe('change list reads', () => {
  it('an older read landing after a newer one changes neither the pane nor the cache', async () => {
    await openRepo('/r')
    const first = g.refreshChanges()
    const second = g.refreshChanges()
    h.compares[1].resolve(list('new.md'))
    await second
    h.compares[0].resolve(list('old.md'))
    await first
    expect(g.getGit().changes).toEqual(list('new.md'))
    expect(cache.repoCache.peek('/r')?.changes).toEqual(list('new.md'))
  })

  it('a list read for one repository does not show once another is selected', async () => {
    await openRepo('/a')
    const reading = g.refreshChanges()
    h.repo = '/b'
    h.compares[0].resolve(list('a.md'))
    await reading
    expect(g.getGit().changes).toBeNull()
    expect(cache.repoCache.peek('/a')?.changes).toEqual(list('a.md'))
  })

  it('a failed older read does not replace a newer list with its error', async () => {
    await openRepo('/r')
    const first = g.refreshChanges()
    const second = g.refreshChanges()
    h.compares[1].resolve(list('new.md'))
    await second
    h.compares[0].reject('boom')
    await first
    expect(g.getGit().changesError).toBeNull()
    expect(g.getGit().changes).toEqual(list('new.md'))
  })
})

describe('hide filter changes', () => {
  it('marks every cached repository stale and reads the status and change list again', async () => {
    await openRepo('/r')
    const reading = g.refreshChanges()
    h.compares[0].resolve(list('a.md'))
    await reading
    expect(cache.repoCache.peek('/r')?.fp).toBe('fp')
    g.reloadForHiddenChange()
    expect(cache.repoCache.peek('/r')).toMatchObject({ fp: null, statusDirty: true })
    expect(h.refreshGit).toHaveBeenCalled()
    expect(h.compares).toHaveLength(2)
  })
})
