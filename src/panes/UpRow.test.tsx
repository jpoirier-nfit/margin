import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    registerRoot: async () => undefined,
    homeDir: async () => '/Users/alex',
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: async () => undefined }))
// These two hooks have no server snapshot; the render reads their current state instead.
vi.mock('../lib/settingsStore', async (orig) => {
  const real = await orig<typeof import('../lib/settingsStore')>()
  return { ...real, useSettings: real.getSettings }
})
vi.mock('../lib/fileOpsStore', async (orig) => {
  const real = await orig<typeof import('../lib/fileOpsStore')>()
  return { ...real, useFileOps: real.getFileOps }
})

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})

import { UpRow } from './UpRow'

type Handlers = {
  onClick: (e: { detail: number }) => void
  onKeyDown: (e: Record<string, unknown>) => void
}
const row = (onUp: () => void) => UpRow({ onUp }) as ReactElement<Handlers & Record<string, unknown>>
const key = (over: Record<string, unknown> = {}) => ({
  key: 'Enter', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
  preventDefault: vi.fn(), stopPropagation: vi.fn(), ...over,
})

describe('the .. row', () => {
  it('is a focusable, labelled button row with no data-path, so selection and Cmd-A skip it', () => {
    const html = renderToStaticMarkup(<UpRow onUp={() => {}} />)
    expect(html).toContain('role="button"')
    expect(html).toContain('tabindex="0"')
    expect(html).toContain('aria-label="Up to the parent folder"')
    expect(html).toContain('<span class="name">..</span>')
    expect(html).not.toContain('data-path')
  })

  it('a click goes up once, and the second click of a double click does not go up again', () => {
    const onUp = vi.fn()
    const el = row(onUp)
    el.props.onClick({ detail: 1 })
    el.props.onClick({ detail: 2 })
    expect(onUp).toHaveBeenCalledTimes(1)
  })

  it('Enter goes up and stops there, so the tree does not start a rename', () => {
    const onUp = vi.fn()
    const e = key()
    row(onUp).props.onKeyDown(e)
    expect(onUp).toHaveBeenCalledTimes(1)
    expect(e.stopPropagation).toHaveBeenCalled()
    expect(e.preventDefault).toHaveBeenCalled()
  })

  it('other keys and modified Enter reach the tree', () => {
    const onUp = vi.fn()
    for (const over of [{ key: 'F2' }, { key: 'Delete' }, { metaKey: true }, { shiftKey: true }]) {
      const e = key(over)
      row(onUp).props.onKeyDown(e)
      expect(e.stopPropagation).not.toHaveBeenCalled()
    }
    expect(onUp).not.toHaveBeenCalled()
  })
})

describe('the files pane header', () => {
  beforeEach(() => {
    storage.clear()
    vi.resetModules()
  })

  async function render(root: string) {
    storage.set('margin.state.v1', JSON.stringify({ root, recents: [root] }))
    const { TreePane } = await import('./TreePane')
    const panel = { id: 'tree', setTitle: () => {} }
    return renderToStaticMarkup(<TreePane {...({ api: panel } as unknown as Parameters<typeof TreePane>[0])} />)
  }

  it('shows the breadcrumb above the buttons and the .. row first in the tree', async () => {
    const html = await render('/Users/alex/dev/margin')
    expect(html.indexOf('class="tree-crumbs"')).toBeGreaterThan(-1)
    expect(html.indexOf('class="tree-crumbs"')).toBeLessThan(html.indexOf('class="tree-head"'))
    expect(html).toMatch(/data-tree-pane="tree"[^>]*><div class="tree-row tree-up"/)
    expect(html).toContain('>margin</span>')
  })

  it('hides the .. row at the disk root and disables the up button', async () => {
    const html = await render('/')
    expect(html).not.toContain('tree-up')
    expect(html).toMatch(/<button type="button" class="crumb-up"[^>]*disabled=""/)
  })
})
