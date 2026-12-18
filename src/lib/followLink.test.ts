import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The fake disk: a path as written, what it resolves to and whether it is a folder. Anything else is missing. */
const disk = vi.hoisted(() => new Map<string, { real: string; dir: boolean }>())
type Req = { path: string; line?: number; fragment?: string } | null
const app = vi.hoisted(() => ({ root: '/work/proj' as string | null, selected: null as string | null, jumpTo: null as Req, anchorTo: null as Req }))
const store = vi.hoisted(() => ({
  openFile: vi.fn(), revealFolder: vi.fn(), setAnchorTo: vi.fn(), setJumpTo: vi.fn(), setTabNotice: vi.fn(),
}))
const opener = vi.hoisted(() => ({ openUrl: vi.fn(async () => undefined) }))

vi.mock('./api', () => ({
  api: {
    canonicalize: vi.fn(async (p: string) => {
      const hit = disk.get(p)
      if (!hit) throw new Error('No such file or directory')
      return hit.real
    }),
    stat: vi.fn(async (p: string) => {
      const hit = [...disk.values()].find((e) => e.real === p)
      if (!hit) throw new Error('No such file or directory')
      return { is_dir: hit.dir }
    }),
  },
}))
vi.mock('./store', () => ({ getApp: () => app, ...store }))
vi.mock('@tauri-apps/plugin-opener', () => opener)

import { api } from './api'
import { dropLinkRequests, followLink, NO_BASE, NO_HEADING, NOT_FOUND, openLinkedFile, OUTSIDE, takePendingHeading } from './followLink'
import { resolveLink } from './mdLinks'

const FROM = '/work/proj/docs/guide.md'
const follow = async (href: string, container = null) => {
  followLink(resolveLink(href, FROM), container)
  await new Promise((r) => setTimeout(r, 0))
}
const nothingOpened = () => {
  expect(store.openFile).not.toHaveBeenCalled()
  expect(store.revealFolder).not.toHaveBeenCalled()
  expect(store.setJumpTo).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  disk.clear()
  Object.assign(app, { root: '/work/proj', selected: null, jumpTo: null, anchorTo: null })
  store.openFile.mockImplementation((p: string) => void (app.selected = p))
  store.setJumpTo.mockReset()
  store.setAnchorTo.mockReset()
  for (const p of [FROM, '/work/proj/docs/other.md', '/work/proj/src/foo.ts', '/work/proj/README.md', '/work/proj/my notes.md'])
    disk.set(p, { real: p, dir: false })
  disk.set('/work/proj/docs', { real: '/work/proj/docs', dir: true })
  disk.set('/work/proj', { real: '/work/proj', dir: true })
  disk.set('/work/proj/link-out.md', { real: '/elsewhere/secret.md', dir: false })
  disk.set('/work/proj/inner-link.md', { real: '/work/proj/README.md', dir: false })
  disk.set('/work/projx/a.md', { real: '/work/projx/a.md', dir: false })
  disk.set('/etc/passwd', { real: '/etc/passwd', dir: false })
})

describe('following a file link', () => {
  it('opens the file resolved against the viewed file through openFile, kept like a search result', async () => {
    await follow('./other.md')
    expect(store.openFile).toHaveBeenCalledWith('/work/proj/docs/other.md', true)
    expect(store.setTabNotice).not.toHaveBeenCalled()
    expect(store.setAnchorTo).toHaveBeenCalledWith(null)
    expect(store.setJumpTo).toHaveBeenCalledWith(null)
  })

  it('opens ../ and %20 paths', async () => {
    await follow('../src/foo.ts')
    expect(store.openFile).toHaveBeenLastCalledWith('/work/proj/src/foo.ts', true)
    await follow('../my%20notes.md')
    expect(store.openFile).toHaveBeenLastCalledWith('/work/proj/my notes.md', true)
  })

  it('jumps to the line of #L42', async () => {
    await follow('../src/foo.ts#L42-L50')
    expect(store.openFile).toHaveBeenCalledWith('/work/proj/src/foo.ts', true)
    expect(store.setJumpTo).toHaveBeenCalledWith({ path: '/work/proj/src/foo.ts', line: 42 })
  })

  it.each(['/work/proj/a.png', '/work/proj/a.mp4', '/work/proj/a.mp3', '/work/proj/a.pdf', '/work/proj/a.csv'])(
    'asks no line of %s, which never shows numbered lines', async (p) => {
      disk.set(p, { real: p, dir: false })
      await follow(`${p}#L3`)
      expect(store.openFile).toHaveBeenCalledWith(p, true)
      expect(store.setJumpTo).toHaveBeenCalledWith(null)
      expect(store.setJumpTo).not.toHaveBeenCalledWith(expect.objectContaining({ line: 3 }))
    },
  )

  it('asks the preview of a Markdown file for the heading, and of no other kind', async () => {
    await follow('other.md#set-up')
    expect(store.setAnchorTo).toHaveBeenLastCalledWith({ path: '/work/proj/docs/other.md', fragment: 'set-up' })
    await follow('../src/foo.ts#set-up')
    expect(store.setAnchorTo).toHaveBeenLastCalledWith(null)
  })

  it.each([
    ['.. out of the root', '../../../etc/passwd'],
    ['%2e%2e out of the root', '%2e%2e/%2e%2e/%2e%2e/etc/passwd'],
    ['an absolute path outside', '/etc/passwd'],
    ['file:// outside', 'file:///etc/passwd'],
    ['a sibling folder sharing the prefix', '/work/projx/a.md'],
  ])('refuses %s with a notice, before touching the disk', async (_n, href) => {
    await follow(href)
    nothingOpened()
    expect(store.setTabNotice).toHaveBeenCalledWith(OUTSIDE)
    expect(api.canonicalize).not.toHaveBeenCalled()
  })

  it('refuses a symlink inside the root that resolves outside it', async () => {
    await follow('/work/proj/link-out.md')
    nothingOpened()
    expect(store.setTabNotice).toHaveBeenCalledWith(OUTSIDE)
  })

  it('opens the resolved path of a symlink that stays inside the root, the one that passed the check', async () => {
    await follow('../inner-link.md#L3')
    expect(store.openFile).toHaveBeenCalledWith('/work/proj/README.md', true)
    expect(store.setJumpTo).toHaveBeenCalledWith({ path: '/work/proj/README.md', line: 3 })
  })

  it('asks for the line and the heading before opening, so the tab scroll restore sees them', async () => {
    await follow('../src/foo.ts#L4')
    expect(store.setJumpTo.mock.invocationCallOrder[0]).toBeLessThan(store.openFile.mock.invocationCallOrder[0])
    await follow('other.md#set-up')
    const last = (a: number[]) => a[a.length - 1]
    expect(last(store.setAnchorTo.mock.invocationCallOrder)).toBeLessThan(last(store.openFile.mock.invocationCallOrder))
  })

  it('clears the line and heading requests when the open is refused (tab cap)', async () => {
    store.openFile.mockImplementation(() => undefined)
    store.setJumpTo.mockImplementation((r: Req) => void (app.jumpTo = r))
    store.setAnchorTo.mockImplementation((r: Req) => void (app.anchorTo = r))
    await follow('other.md#set-up')
    expect(app.anchorTo).toBeNull()
    await follow('../src/foo.ts#L4')
    expect(app.jumpTo).toBeNull()
  })

  it('says File not found for a missing file', async () => {
    await follow('missing.md')
    nothingOpened()
    expect(store.setTabNotice).toHaveBeenCalledWith(NOT_FOUND)
  })

  it('reveals a folder in the tree instead of opening it', async () => {
    await follow('../docs/')
    expect(store.revealFolder).toHaveBeenCalledWith('/work/proj/docs')
    expect(store.openFile).not.toHaveBeenCalled()
    await follow('..')
    expect(store.revealFolder).toHaveBeenLastCalledWith('/work/proj')
  })

  it('refuses everything with no open folder', async () => {
    app.root = null
    await follow('./other.md')
    nothingOpened()
    expect(store.setTabNotice).toHaveBeenCalledWith(OUTSIDE)
  })

  it('shows no notice for a missing file once the open folder changed', async () => {
    vi.mocked(api.canonicalize).mockImplementationOnce(async () => {
      app.root = '/other'
      throw new Error('No such file or directory')
    })
    await openLinkedFile({ kind: 'file', path: '/work/proj/missing.md', line: null, heading: null })
    expect(store.setTabNotice).not.toHaveBeenCalled()
  })

  it('does nothing when the open folder changed while it checked the disk', async () => {
    vi.mocked(api.canonicalize).mockImplementationOnce(async (p: string) => {
      app.root = '/other'
      return p
    })
    await openLinkedFile({ kind: 'file', path: '/work/proj/README.md', line: null, heading: null })
    nothingOpened()
    expect(store.setTabNotice).not.toHaveBeenCalled()
  })
})

describe('following other links', () => {
  it('opens http and https in the browser', async () => {
    await follow('https://example.com/a')
    await follow('http://example.com/b')
    expect(opener.openUrl.mock.calls).toEqual([['https://example.com/a'], ['http://example.com/b']])
    nothingOpened()
  })

  it.each(['mailto:someone@example.com', 'javascript:alert(1)', 'data:text/html,x', 'vbscript:x', '#', '', '//example.com/x'])(
    '%j does nothing at all', async (href) => {
      await follow(href)
      nothingOpened()
      expect(opener.openUrl).not.toHaveBeenCalled()
      expect(store.setTabNotice).not.toHaveBeenCalled()
    },
  )

  it('scrolls the preview to a same-document heading, or says it is not there', () => {
    const el = { id: 'user-content-set-up', scrollIntoView: vi.fn() }
    const box = { querySelectorAll: () => [el], scrollIntoView: vi.fn() }
    followLink(resolveLink('#set-up', FROM), box)
    expect(el.scrollIntoView).toHaveBeenCalled()
    expect(store.setTabNotice).not.toHaveBeenCalled()
    followLink(resolveLink('#nope', FROM), box)
    expect(store.setTabNotice).toHaveBeenCalledWith(NO_HEADING)
  })

  it('#L10 jumps to a line of the viewed file', async () => {
    await follow('#L10')
    expect(store.openFile).toHaveBeenCalledWith(FROM, true)
    expect(store.setJumpTo).toHaveBeenCalledWith({ path: FROM, line: 10 })
  })

  it('a relative link without a viewed file says so', () => {
    followLink(resolveLink('./other.md', null), null)
    expect(store.setTabNotice).toHaveBeenCalledWith(NO_BASE)
    nothingOpened()
  })
})

describe('takePendingHeading', () => {
  const el = () => ({ id: 'user-content-set-up', scrollIntoView: vi.fn() })

  it('scrolls the preview of the asked-for file once and clears the request', () => {
    const h = el()
    takePendingHeading({ path: '/a.md', fragment: 'set-up' }, '/a.md', { querySelectorAll: () => [h], scrollIntoView: vi.fn() })
    expect(h.scrollIntoView).toHaveBeenCalled()
    expect(store.setAnchorTo).toHaveBeenCalledWith(null)
  })

  it('leaves a request for another file alone', () => {
    const h = el()
    takePendingHeading({ path: '/b.md', fragment: 'set-up' }, '/a.md', { querySelectorAll: () => [h], scrollIntoView: vi.fn() })
    takePendingHeading(null, '/a.md', { querySelectorAll: () => [h], scrollIntoView: vi.fn() })
    expect(h.scrollIntoView).not.toHaveBeenCalled()
    expect(store.setAnchorTo).not.toHaveBeenCalled()
  })

  it('says when the heading is missing and still clears the request', () => {
    takePendingHeading({ path: '/a.md', fragment: 'nope' }, '/a.md', { querySelectorAll: () => [el()], scrollIntoView: vi.fn() })
    expect(store.setTabNotice).toHaveBeenCalledWith(NO_HEADING)
    expect(store.setAnchorTo).toHaveBeenCalledWith(null)
  })
})

describe('dropLinkRequests', () => {
  it('clears only the requests for that path that the view cannot use', () => {
    app.jumpTo = { path: '/a.md', line: 3 }
    app.anchorTo = { path: '/a.md', fragment: 'x' }
    dropLinkRequests('/a.md', { line: true, heading: true })
    expect(store.setJumpTo).not.toHaveBeenCalled()
    expect(store.setAnchorTo).not.toHaveBeenCalled()
    dropLinkRequests('/b.md', { line: false, heading: false })
    expect(store.setJumpTo).not.toHaveBeenCalled()
    expect(store.setAnchorTo).not.toHaveBeenCalled()
    dropLinkRequests('/a.md', { line: true, heading: false })
    expect(store.setAnchorTo).toHaveBeenCalledWith(null)
    expect(store.setJumpTo).not.toHaveBeenCalled()
    dropLinkRequests('/a.md', { line: false, heading: true })
    expect(store.setJumpTo).toHaveBeenCalledWith(null)
  })
})
