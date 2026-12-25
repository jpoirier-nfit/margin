import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockviewApi } from 'dockview-react'

const tauri = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  invoked: [] as { cmd: string; args: unknown }[],
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, h: (e: { payload: unknown }) => void) => {
    tauri.handlers.set(name, h)
    return () => tauri.handlers.delete(name)
  },
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: unknown) => {
    tauri.invoked.push({ cmd, args })
    return null
  },
}))
vi.mock('./api', () => ({ api: {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
let dialog: unknown = null
vi.stubGlobal('document', { querySelector: (s: string) => (s === '[aria-modal="true"]' ? dialog : null) })
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} })

const rect = (left: number, top: number, width: number, height: number) => ({ getBoundingClientRect: () => ({ left, top, width, height }) })
/** A dock pane whose group is 30 px of tabs over its content. Touching anything that would change it throws. */
function panel(id: string, isVisible = true, left = 100) {
  const no = () => {
    throw new Error('a picture changes nothing')
  }
  const element = { ...rect(left, 50, 400, 330), querySelector: (s: string) => (s === '.dv-content-container' ? rect(left, 80, 400, 300) : null) }
  return { id, params: {}, api: { isVisible, setActive: no, setSize: no }, group: { element } }
}
const dockOf = (...panels: ReturnType<typeof panel>[]) =>
  ({ panels, activePanel: panels[0], getPanel: (id: string) => panels.find((p) => p.id === id) }) as unknown as DockviewApi

const BOX = { x: 100, y: 80, width: 400, height: 300 }
let m: typeof import('./panelPicture')

beforeEach(async () => {
  vi.resetModules()
  tauri.handlers.clear()
  tauri.invoked = []
  dialog = null
  m = await import('./panelPicture')
})

describe('panelReply', () => {
  it.each(['tree', 'tree:2', 'viewer', 'recent', 'git', 'changes', 'split:1', 'web:1'])('says where the content of the visible pane %s is', (id) => {
    expect(m.panelReply(id, true, dockOf(panel(id)))).toEqual({ frame: { pane: BOX, shown: BOX, image: null } })
  })

  it('refuses every pane with the setting off, before it looks at the dock', () => {
    for (const id of ['viewer', 'web:1', 'gone']) expect(m.panelReply(id, false, dockOf(panel('viewer'), panel('web:1')))).toEqual({ error: m.PANELS_OFF })
  })

  it('has no frame for a pane behind another tab or outside the window, and refuses one that is closed', () => {
    expect(m.panelReply('git', true, dockOf(panel('git', false)))).toEqual({ frame: null })
    expect(m.panelReply('git', true, dockOf(panel('git', true, 1000)))).toEqual({ frame: null })
    expect(m.panelReply('git', true, dockOf(panel('viewer')))).toEqual({ error: 'the pane is closed' })
    expect(m.panelReply('git', true, null)).toEqual({ error: 'the pane is closed' })
  })

  it('cuts a pane that reaches past the window to the part inside it', () => {
    expect(m.panelReply('git', true, dockOf(panel('git', true, 800))).frame?.shown).toEqual({ x: 800, y: 80, width: 200, height: 300 })
  })

  it('refuses while a dialog is open', () => {
    dialog = {}
    expect(m.panelReply('viewer', true, dockOf(panel('viewer')))).toEqual({ error: m.DIALOG_OPEN })
  })
})

describe('the bridge with the setting on and off', () => {
  it('reports the setting and reads it again at each request', async () => {
    const b = await import('./bridge')
    const { setDock } = await import('./dock')
    const { setAiPanels } = await import('./settingsStore')
    setDock(dockOf(panel('viewer'), panel('web:1')))
    const stop = b.startBridge(() => () => {})
    await vi.waitFor(() => expect(tauri.handlers.has('bridge-pane')).toBe(true))
    const ask = (id: number) => tauri.handlers.get('bridge-pane')?.({ payload: { id, path: '', ops: [], stopOnError: true, snapshot: true, pane: 'web:1' } })
    const answers = () => tauri.invoked.filter((c) => c.cmd === 'bridge_pane_reply').map((c) => c.args)

    expect(b.bridgeSnapshot(false).aiPanels).toBe(true)
    ask(1)
    expect(answers()).toEqual([{ id: 1, reply: { frame: { pane: BOX, shown: BOX, image: null } } }])

    setAiPanels(false)
    expect(b.bridgeSnapshot(false).aiPanels).toBe(false)
    ask(2)
    expect(answers()[1]).toEqual({ id: 2, reply: { error: m.PANELS_OFF } })
    stop()
  })
})
