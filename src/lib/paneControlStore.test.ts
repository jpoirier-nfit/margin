import { beforeEach, describe, expect, it, vi } from 'vitest'

const tauri = vi.hoisted(() => ({ invoked: [] as { cmd: string; args: unknown }[], taken: true }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: unknown) => {
    tauri.invoked.push({ cmd, args })
    return cmd === 'bridge_pane_reply' ? tauri.taken : null
  },
}))

import type { Geometry, PaneOp } from './paneControl'
import type { PaneHandle, PaneReply } from './paneControlStore'

let store: typeof import('./paneControlStore')
const PATH = '/r/src/a.ts'
const TEXT = Array.from({ length: 20 }, (_, i) => `const v${i} = ${i}`).join('\n')
const geo: Geometry = { view: 'source', lineTop: 8, lineHeight: 18, clientHeight: 90, scrollHeight: 8 + 20 * 18 + 8, scrollTop: 0 }

beforeEach(async () => {
  vi.resetModules()
  tauri.invoked = []
  tauri.taken = true
  store = await import('./paneControlStore')
})

function mount(path = PATH, g: Geometry | null = geo) {
  const scrolls: [number, boolean][] = []
  const handle: PaneHandle = { geometry: () => g, scrollTo: (top, smooth) => void scrolls.push([top, smooth]) }
  const off = store.registerPane(path, handle)
  store.paneLoaded(path, TEXT, TEXT.length, false, false)
  return { scrolls, off }
}
const hl = (id: string, line: number): PaneOp => ({ op: 'highlight', id, line, toLine: line, startCol: null, endCol: null, colour: 'yellow', note: null })
const ask = (ops: PaneOp[], ok = true, id = 1, stopOnError = true) => store.handlePaneRequest({ id, path: PATH, ops, stopOnError }, () => ok)
const replies = () => tauri.invoked.filter((i) => i.cmd === 'bridge_pane_reply').map((i) => i.args as { id: number; reply: PaneReply })

describe('a bridge-pane request', () => {
  it('applies the operations, scrolls the pane and answers with the model after them', async () => {
    const { scrolls } = mount()
    const reply = ask([{ op: 'scroll', target: { to: 'line', line: 5 }, smooth: true }, hl('h', 5)], true, 42)
    expect(scrolls).toEqual([[8 + 4 * 18, true]])
    expect(reply.results?.map((r) => r.status)).toEqual(['applied', 'applied'])
    expect(reply.model).toMatchObject({ path: PATH, totalLines: 20, view: 'source', visible: { fromLine: 5, toLine: 9 } })
    expect(reply.model?.highlights.map((h) => h.id)).toEqual(['h'])
    await vi.waitFor(() => expect(replies()).toEqual([{ id: 42, reply }]))
    expect(store.getPane(PATH)?.highlights).toHaveLength(1)
  })

  it('refuses a path that is not one of the AI split panes and changes nothing', async () => {
    mount()
    const before = store.getPane(PATH)
    const reply = ask([hl('h', 1)], false, 7)
    expect(reply).toEqual({ error: 'the pane is closed' })
    expect(store.getPane(PATH)).toBe(before)
    await vi.waitFor(() => expect(replies()[0]).toEqual({ id: 7, reply: { error: 'the pane is closed' } }))
    expect(store.handlePaneRequest({ id: 8, path: 42 as never, ops: [], stopOnError: true }, () => true)).toEqual({ error: 'the pane is closed' })
  })

  it('answers a snapshot request with the frame and the model as it is, changing nothing', async () => {
    const frame = { pane: { x: 1, y: 2, width: 3, height: 4 }, shown: { x: 1, y: 2, width: 3, height: 4 }, image: null }
    const off = store.registerPane(PATH, { geometry: () => geo, scrollTo: () => {}, frame: () => frame })
    store.paneLoaded(PATH, TEXT, TEXT.length, false, false)
    ask([hl('h', 2)])
    const before = store.getPane(PATH)
    const reply = store.handlePaneRequest({ id: 5, path: PATH, ops: [hl('x', 1)], stopOnError: true, snapshot: true }, () => true)
    expect(reply.frame).toEqual(frame)
    expect(reply.results).toEqual([])
    expect(reply.model?.highlights.map((h) => h.id)).toEqual(['h'])
    expect(store.getPane(PATH)).toBe(before)
    await vi.waitFor(() => expect(replies().find((r) => r.id === 5)).toEqual({ id: 5, reply }))
    off()
    expect(store.handlePaneRequest({ id: 6, path: PATH, ops: [], stopOnError: true, snapshot: true }, () => true).frame).toBeNull()
  })

  it('refuses a snapshot of a pane that is not one of the AI split panes, with no frame', async () => {
    store.registerPane(PATH, { geometry: () => geo, scrollTo: () => {}, frame: () => ({ pane: { x: 0, y: 0, width: 1, height: 1 }, shown: { x: 0, y: 0, width: 1, height: 1 }, image: null }) })
    const reply = store.handlePaneRequest({ id: 9, path: PATH, ops: [], stopOnError: true, snapshot: true }, () => false)
    expect(reply).toEqual({ error: 'the pane is closed' })
    await vi.waitFor(() => expect(replies()).toEqual([{ id: 9, reply: { error: 'the pane is closed' } }]))
  })

  it('tells the AI once about lines dropped on reload and about the owner scrolling, then starts over', async () => {
    mount()
    ask([hl('keep', 2), hl('gone', 15)])
    store.paneLoaded(PATH, 'a\nb\nc', 5, false, false)
    store.paneOwnerScrolled(PATH)
    const first = ask([hl('more', 1)])
    await vi.waitFor(() => expect(store.getPane(PATH)?.notices).toEqual([]))
    expect(first.model?.ownerScrolled).toBe(true)
    expect(first.model?.notices).toEqual([
      'highlight "gone" dropped: line 15 is gone after the file reloaded (3 lines)',
      'the owner scrolled the pane; visible says where it is now',
    ])
    expect(first.model?.highlights.map((h) => h.id)).toEqual(['keep', 'more'])
    const second = ask([hl('again', 1)])
    expect([second.model?.ownerScrolled, second.model?.notices]).toEqual([false, []])
  })

  it('gives notices to one of two answers built before either reached the bridge, and clears them once', async () => {
    mount()
    ask([hl('gone', 15)])
    store.paneLoaded(PATH, 'a\nb', 3, false, false)
    store.paneOwnerScrolled(PATH)
    const first = ask([hl('a', 1)], true, 11)
    const second = ask([hl('b', 1)], true, 12)
    expect(first.model?.notices).toHaveLength(2)
    expect(first.model?.ownerScrolled).toBe(true)
    expect([second.model?.ownerScrolled, second.model?.notices]).toEqual([false, []])
    await vi.waitFor(() => expect(replies()).toHaveLength(3))
    await vi.waitFor(() => expect(store.getPane(PATH)?.notices).toEqual([]))
    expect(store.getPane(PATH)?.ownerScrolled).toBe(false)
  })

  it('keeps an owner scroll that came after the answer was built, for the next call', async () => {
    mount()
    store.paneOwnerScrolled(PATH)
    const first = ask([hl('a', 1)], true, 21)
    expect(first.model?.ownerScrolled).toBe(true)
    store.paneOwnerScrolled(PATH)
    await vi.waitFor(() => expect(replies()).toHaveLength(1))
    await Promise.resolve()
    expect(store.getPane(PATH)?.ownerScrolled).toBe(true)
    const next = ask([hl('b', 1)], true, 22)
    expect(next.model?.ownerScrolled).toBe(true)
    expect(next.model?.notices).toEqual(['the owner scrolled the pane; visible says where it is now'])
  })

  it('hands the notices of an answer the bridge did not take to the next answer, even past one built in between', async () => {
    mount()
    store.paneOwnerScrolled(PATH)
    tauri.taken = false
    const lost = ask([hl('a', 1)], true, 31)
    tauri.taken = true
    const between = ask([hl('b', 1)], true, 32)
    expect([lost.model?.ownerScrolled, between.model?.ownerScrolled]).toEqual([true, false])
    await vi.waitFor(() => expect(replies()).toHaveLength(2))
    await Promise.resolve()
    expect(store.getPane(PATH)?.ownerScrolled).toBe(true)
    expect(ask([hl('c', 1)], true, 33).model?.ownerScrolled).toBe(true)
  })

  it('keeps the notices and the owner-scroll flag when the bridge no longer waits for the answer', async () => {
    mount()
    store.paneOwnerScrolled(PATH)
    tauri.taken = false
    const late = ask([hl('a', 1)], true, 5)
    expect(late.model?.ownerScrolled).toBe(true)
    await vi.waitFor(() => expect(replies()).toHaveLength(1))
    await Promise.resolve()
    expect(store.getPane(PATH)?.ownerScrolled).toBe(true)
    tauri.taken = true
    const next = ask([hl('b', 1)], true, 6)
    expect(next.model?.notices).toEqual(['the owner scrolled the pane; visible says where it is now'])
    await vi.waitFor(() => expect(store.getPane(PATH)?.ownerScrolled).toBe(false))
  })

  it('refuses a scroll when the pane is not mounted, but still applies the rest without stop-on-error', () => {
    store.paneLoaded(PATH, TEXT, TEXT.length, false, false)
    const reply = ask([{ op: 'scroll', target: { to: 'top' }, smooth: false }, hl('h', 1)], true, 3, false)
    expect(reply.results?.map((r) => r.status)).toEqual(['refused', 'applied'])
    expect(reply.results?.[0].reason).toBe('the pane is not on screen')
  })

  it('says a line highlight in a Markdown pane that is not measured yet is to be shown on a rendered block', () => {
    store.paneLoaded('/r/notes.md', '# a\n\nb', 7, false, false)
    const reply = store.handlePaneRequest({ id: 4, path: '/r/notes.md', ops: [hl('h', 1)], stopOnError: true }, () => true)
    expect(reply.results?.[0]).toMatchObject({ status: 'applied', reason: expect.stringContaining('on a rendered block') })
    store.paneLoaded(PATH, TEXT, TEXT.length, false, false)
    expect(ask([hl('h', 1)]).results?.[0]).toEqual({ status: 'applied', reason: null })
  })

  it('treats a missing stop_on_error as on', () => {
    mount()
    const reply = store.handlePaneRequest({ id: 1, path: PATH, ops: [hl('a', 99), hl('b', 1)] } as never, () => true)
    expect(reply.results?.map((r) => r.status)).toEqual(['refused', 'skipped'])
  })
})

describe('the pane models', () => {
  it('are reported when they change, with growing seq, and dropped when their pane leaves the dock', async () => {
    mount()
    store.pushPaneReports()
    store.pushPaneReports()
    const reports = () => tauri.invoked.filter((i) => i.cmd === 'bridge_report_panes').map((i) => (i.args as { models: { path: string; seq: number }[] }).models)
    expect(reports()).toHaveLength(1)
    const seq = reports()[0][0].seq
    ask([hl('h', 1)])
    store.pushPaneReports()
    expect(reports()).toHaveLength(2)
    expect(reports()[1][0].seq).toBeGreaterThan(seq)
    store.prunePanes((p) => p !== PATH)
    expect(store.getPane(PATH)).toBeNull()
    store.pushPaneReports()
    expect(reports()[2]).toEqual([])
  })

  it('notify subscribers on every change, and a media pane loads with no lines and no hash', () => {
    const seen = vi.fn()
    const off = store.subscribePanes(seen)
    store.paneMedia('/r/pic.png', 1234)
    expect(seen).toHaveBeenCalledTimes(1)
    expect(store.getPane('/r/pic.png')?.loaded).toMatchObject({ size: 1234, mtimeMs: 0, hash: '', lengths: [] })
    store.paneMedia('/r/pic.png', 1234, 1_700_000_000_123)
    store.paneLoaded('/r/t.txt', 'x', 1, false, false, 1_700_000_000_456)
    const loaded = Object.fromEntries(store.paneReports().map((r) => [r.path, r.loaded?.mtimeMs]))
    expect(loaded).toEqual({ '/r/pic.png': 1_700_000_000_123, '/r/t.txt': 1_700_000_000_456 })
    expect(seen).toHaveBeenCalledTimes(3)
    off()
    store.paneMedia('/r/pic.png', 1)
    expect(seen).toHaveBeenCalledTimes(3)
  })

  it('a pane unmounting keeps its model until it leaves the dock, and only its own handle unregisters', () => {
    const first = mount()
    const second = store.registerPane(PATH, { geometry: () => null, scrollTo: () => {} })
    first.off()
    expect(ask([{ op: 'scroll', target: { to: 'top' }, smooth: false }]).results?.[0].reason).toBe('the pane is not on screen')
    second()
    expect(store.getPane(PATH)).not.toBeNull()
  })
})
