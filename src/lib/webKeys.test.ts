import { beforeEach, describe, expect, it, vi } from 'vitest'

/** A stand-in DOM element: a tag and the `data-web-pane` ancestor it sits in, if any. */
class FakeElement {
  isContentEditable = false
  constructor(public tagName: string, private inWebPane: boolean) {}
  closest(selector: string) {
    return selector === '[data-web-pane]' && this.inWebPane ? this : null
  }
}
vi.stubGlobal('HTMLElement', FakeElement)
const doc = { activeElement: null as FakeElement | null, execCommand: vi.fn() }
vi.stubGlobal('document', doc)

const calls = vi.hoisted(() => ({ closed: [] as string[], undo: 0, redo: 0 }))
vi.mock('./store', () => ({ getApp: () => ({ tabs: { active: '/a/x.ts' } }), closeFileTab: (p: string) => void calls.closed.push(p) }))
vi.mock('./fileOpsStore', () => ({
  undo: async () => void calls.undo++,
  redo: async () => void calls.redo++,
  setSelection: () => {},
  getFileOps: () => ({}),
  useFileOps: () => ({}),
  dismissToast: () => {},
}))
vi.mock('./hiddenStore', () => ({ useHidden: () => ({}) }))
vi.mock('./settingsStore', () => ({ getSettings: () => ({ fileOps: { master: true } }), useSettings: () => ({}) }))
vi.mock('@tauri-apps/api/menu', () => ({}))

const { isWebContent } = await import('./keys')
const { closeActiveTab } = await import('./closeTab')
const { editCommand } = await import('../FileOpsUI')

let clock = 1_000_000
beforeEach(() => {
  clock += 10_000
  vi.spyOn(Date, 'now').mockReturnValue(clock)
  calls.closed = []
  calls.undo = 0
  calls.redo = 0
  doc.execCommand.mockClear()
})

describe('keys while a web pane has focus', () => {
  it('knows focus is in a web pane only inside data-web-pane', () => {
    expect(isWebContent(new FakeElement('IFRAME', true) as unknown as Element)).toBe(true)
    expect(isWebContent(new FakeElement('IFRAME', false) as unknown as Element)).toBe(false)
    expect(isWebContent(null)).toBe(false)
  })

  it('Cmd-W closes no file tab', () => {
    doc.activeElement = new FakeElement('IFRAME', true)
    closeActiveTab()
    expect(calls.closed).toEqual([])
    doc.activeElement = new FakeElement('DIV', false)
    closeActiveTab()
    expect(calls.closed).toEqual(['/a/x.ts'])
  })

  it('the Edit menu undoes, redoes and selects nothing', () => {
    doc.activeElement = new FakeElement('IFRAME', true)
    for (const cmd of ['undo', 'redo', 'selectAll'] as const) editCommand(cmd)
    expect([calls.undo, calls.redo, doc.execCommand.mock.calls.length]).toEqual([0, 0, 0])
    doc.activeElement = new FakeElement('DIV', false)
    editCommand('undo')
    expect(calls.undo).toBe(1)
  })
})
