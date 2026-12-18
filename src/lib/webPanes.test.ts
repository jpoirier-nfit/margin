import { describe, expect, it, vi } from 'vitest'
import { homePosition, isBrokenLayout, isCloseablePane, isWebPane, MAX_WEB_PANES, nextWebPaneId } from './panes'
import type { WebBookmark } from './webBookmarks'
import {
  blockedNoticePane, closeWebPane, initialWebPaneView, lockedBookmark, openWebPaneNotice, resolveWebPane, webPaneShowing, webPaneStep, type WebPaneEvent, type WebPaneView,
} from './webPanes'

const LOCKED: WebBookmark = { id: 'b1', name: 'Dashboard', url: 'http://127.0.0.1:8080/', locked: true }
const OPEN: WebBookmark = { id: 'b2', name: 'Docs', url: 'http://localhost:3000/', locked: false }
const BOOKMARKS = [LOCKED, OPEN]

describe('resolveWebPane', () => {
  it('loads the bookmark address as Settings has it', () => {
    expect(resolveWebPane({ bookmark: 'b2' }, BOOKMARKS, 'tauri://localhost')).toEqual({ ok: true, bookmark: OPEN, url: OPEN.url })
  })

  it.each([
    ['no params', undefined],
    ['params that are not an object', 'b1'],
    ['a bookmark id that is not a string', { bookmark: 1 }],
    ['a bookmark that was removed', { bookmark: 'b9' }],
    ['an address in the params but no bookmark', { url: 'http://127.0.0.1:8080/' }],
  ])('shows an error for %s', (_, params) => {
    const t = resolveWebPane(params, BOOKMARKS, undefined)
    expect(t.ok).toBe(false)
    if (!t.ok) expect(t.title).toBe('This bookmark was removed')
  })

  it('never loads an address that no longer passes the check, and says why', () => {
    const bad = [{ ...OPEN, url: 'http://127.0.0.1@evil.example/' }]
    const t = resolveWebPane({ bookmark: 'b2' }, bad, undefined)
    expect(t).toMatchObject({ ok: false, title: 'This address is not allowed' })
  })

  it("refuses Margin's own origin", () => {
    const dev = [{ ...OPEN, url: 'http://localhost:1420/' }]
    expect(resolveWebPane({ bookmark: 'b2' }, dev, 'http://localhost:1420').ok).toBe(false)
    expect(resolveWebPane({ bookmark: 'b2' }, dev, 'tauri://localhost').ok).toBe(true)
  })
})

describe('locking and closing', () => {
  it('is locked only through a locked bookmark that still exists', () => {
    expect(lockedBookmark({ bookmark: 'b1' }, BOOKMARKS)).toEqual(LOCKED)
    expect(lockedBookmark({ bookmark: 'b2' }, BOOKMARKS)).toBeNull()
    expect(lockedBookmark({ bookmark: 'b9' }, BOOKMARKS)).toBeNull()
  })

  const panel = (bookmark: string) => ({ id: 'web:1', params: { bookmark }, api: { close: vi.fn() } })

  it('asks before closing a locked pane and keeps it when the answer is no', async () => {
    const p = panel('b1')
    const confirm = vi.fn(async () => false)
    expect(await closeWebPane(p, BOOKMARKS, confirm)).toBe(false)
    expect(confirm).toHaveBeenCalledWith('Dashboard')
    expect(p.api.close).not.toHaveBeenCalled()
  })

  it('closes a locked pane after a yes', async () => {
    const p = panel('b1')
    expect(await closeWebPane(p, BOOKMARKS, async () => true)).toBe(true)
    expect(p.api.close).toHaveBeenCalledOnce()
  })

  it('closes an unlocked pane, or one whose bookmark is gone, without asking', async () => {
    for (const id of ['b2', 'b9']) {
      const p = panel(id)
      const confirm = vi.fn(async () => false)
      expect(await closeWebPane(p, BOOKMARKS, confirm)).toBe(true)
      expect(confirm).not.toHaveBeenCalled()
      expect(p.api.close).toHaveBeenCalledOnce()
    }
  })
})

describe('web pane ids and layout', () => {
  it('names panes web:<n>', () => {
    expect(isWebPane('web:1')).toBe(true)
    for (const id of ['web', 'web:', 'web:x', 'xweb:1', 'web:1:2']) expect(isWebPane(id)).toBe(false)
    expect(nextWebPaneId(['tree', 'viewer'])).toBe('web:1')
    expect(nextWebPaneId(['web:2', 'web:7', 'split:9'])).toBe('web:8')
    expect(isCloseablePane('web:3')).toBe(true)
  })

  it('opens beside the preview, and later ones as tabs of the first', () => {
    expect(homePosition('web:1', ['tree', 'viewer'])).toEqual({ referencePanel: 'viewer', direction: 'right' })
    expect(homePosition('web:2', ['tree', 'viewer', 'web:1'])).toEqual({ referencePanel: 'web:1', direction: 'within' })
    expect(homePosition('web:1', ['tree'])).toEqual({ direction: 'right' })
  })

  const layout = (views: string[], component: string) => ({
    grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { views, id: '1' }, size: 100 }] } },
    panels: Object.fromEntries(views.map((v) => [v, { id: v, contentComponent: v === 'viewer' ? 'viewer' : component, params: { bookmark: 'b9' } }])),
  })

  it('a saved layout with web panes is sound, also when their bookmark is gone', () => {
    expect(isBrokenLayout(layout(['viewer', 'web:1', 'web:2'], 'web'))).toBe(false)
  })

  it('a web pane id with another component is broken', () => {
    expect(isBrokenLayout(layout(['viewer', 'web:1'], 'browser'))).toBe(true)
    expect(isBrokenLayout(layout(['viewer', 'webpage'], 'web'))).toBe(true)
  })

  it('finds the open pane showing an address', () => {
    const panels = [{ id: 'viewer' }, { id: 'web:1', params: { bookmark: 'b1' } }, { id: 'web:2', params: { bookmark: 'b2' } }]
    expect(webPaneShowing(panels, BOOKMARKS, OPEN.url)?.id).toBe('web:2')
    expect(webPaneShowing(panels, BOOKMARKS, 'http://localhost:1/')).toBeUndefined()
    expect(webPaneShowing([{ id: 'split:1', params: { bookmark: 'b1' } }], BOOKMARKS, LOCKED.url)).toBeUndefined()
  })

  it('names why nothing opened', () => {
    expect(openWebPaneNotice('full', MAX_WEB_PANES)).toMatch(`at most ${MAX_WEB_PANES}`)
    expect(openWebPaneNotice('refused', MAX_WEB_PANES)).toMatch(/not allowed/)
    expect(openWebPaneNotice('unknown', MAX_WEB_PANES)).toMatch(/no longer exists/)
    expect(openWebPaneNotice('opened', MAX_WEB_PANES)).toBeNull()
    expect(openWebPaneNotice('shown', MAX_WEB_PANES)).toBeNull()
  })
})

describe('webPaneStep', () => {
  const run = (start: WebPaneView, ...events: WebPaneEvent[]) => events.reduce(webPaneStep, start)

  it('a hidden pane has no frame until it is shown, then checks the server first', () => {
    expect(initialWebPaneView(false)).toEqual({ phase: 'hidden', attempt: 0 })
    expect(initialWebPaneView(true)).toEqual({ phase: 'checking', attempt: 1 })
    expect(run(initialWebPaneView(false), { type: 'show' })).toEqual({ phase: 'checking', attempt: 1 })
  })

  it.each([
    ['a server that answers loads the frame', [{ type: 'probed', attempt: 1, up: true }], { phase: 'loading', attempt: 1 }],
    ['a server that is down offers Retry', [{ type: 'probed', attempt: 1, up: false }], { phase: 'down', attempt: 1 }],
    ['Retry checks again with a new attempt', [{ type: 'probed', attempt: 1, up: false }, { type: 'reload' }], { phase: 'checking', attempt: 2 }],
    ['the frame load event marks it ready', [{ type: 'probed', attempt: 1, up: true }, { type: 'loaded', attempt: 1 }], { phase: 'ready', attempt: 1 }],
    ['Reload makes a new frame', [{ type: 'probed', attempt: 1, up: true }, { type: 'loaded', attempt: 1 }, { type: 'reload' }], { phase: 'checking', attempt: 2 }],
    ['an older check answering late is ignored', [{ type: 'reload' }, { type: 'probed', attempt: 1, up: true }], { phase: 'checking', attempt: 2 }],
    ['a load from an older frame is ignored', [{ type: 'probed', attempt: 1, up: true }, { type: 'loaded', attempt: 0 }], { phase: 'loading', attempt: 1 }],
    ['hiding drops the frame', [{ type: 'probed', attempt: 1, up: true }, { type: 'hide' }], { phase: 'hidden', attempt: 1 }],
    ['a check that ends after hiding changes nothing', [{ type: 'hide' }, { type: 'probed', attempt: 1, up: true }], { phase: 'hidden', attempt: 1 }],
    ['reload while hidden waits for show', [{ type: 'hide' }, { type: 'reload' }], { phase: 'hidden', attempt: 1 }],
    ['showing again checks again', [{ type: 'hide' }, { type: 'show' }], { phase: 'checking', attempt: 2 }],
    ['show while shown changes nothing', [{ type: 'show' }], { phase: 'checking', attempt: 1 }],
  ] as [string, WebPaneEvent[], WebPaneView][])('%s', (_, events, want) => {
    expect(run(initialWebPaneView(true), ...events)).toEqual(want)
  })
})

describe('blockedNoticePane', () => {
  const pane = (id: string, visible = true) => ({ id, visible })
  it.each([
    ['the active web pane', [pane('web:1'), pane('web:2')], 'web:2', 'web:2'],
    ['the only web pane on screen when another pane is active', [pane('web:1'), pane('web:2', false), pane('viewer')], 'viewer', 'web:1'],
    ['no pane when several are on screen and none is active', [pane('web:1'), pane('web:2'), pane('viewer')], 'viewer', null],
    ['no pane when the active web pane is hidden and two others show', [pane('web:1', false), pane('web:2'), pane('web:3')], 'web:1', null],
    ['no pane when none is on screen', [pane('web:1', false)], undefined, null],
    ['never a pane that is not a web pane', [pane('split:1')], 'split:1', null],
  ] as [string, { id: string; visible: boolean }[], string | undefined, string | null][])('goes to %s', (_, panes, active, want) => {
    expect(blockedNoticePane(panes, active)).toBe(want)
  })

  it('goes to no pane while a PDF frame has focus, since a link in the PDF tried it', () => {
    expect(blockedNoticePane([pane('web:1')], 'web:1', true)).toBeNull()
  })
})
