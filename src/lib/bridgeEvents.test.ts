import { beforeEach, describe, expect, it, vi } from 'vitest'

const tauri = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  invoked: [] as string[],
  activity: null as unknown,
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, h: (e: { payload: unknown }) => void) => {
    tauri.handlers.set(name, h)
    return () => tauri.handlers.delete(name)
  },
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => {
    tauri.invoked.push(cmd)
    return cmd === 'bridge_activity' ? tauri.activity : null
  },
}))
vi.mock('./api', () => ({ api: {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
vi.stubGlobal('document', { querySelector: () => null })

const record = (calls: number, lastCall: string) => ({
  lastCall, lastAtMs: 1, ageMs: 0, calls, activeSecs: 60, connectedSecs: 300,
})

beforeEach(() => {
  vi.resetModules()
  tauri.handlers.clear()
  tauri.invoked = []
})

describe('startBridge and the activity record', () => {
  it('reads the record once at start and then follows the bridge-activity event', async () => {
    tauri.activity = record(4, 'margin_get_state')
    const b = await import('./bridge')
    const p = await import('./presence')
    const stop = b.startBridge(() => () => {})
    await vi.waitFor(() => expect(p.getActivity()?.calls).toBe(4))
    expect(tauri.invoked).toContain('bridge_activity')
    tauri.handlers.get('bridge-activity')?.({ payload: record(5, 'margin_open_file') })
    expect(p.getActivity()?.lastCall).toBe('margin_open_file')
    stop()
    await vi.waitFor(() => expect(tauri.handlers.has('bridge-activity')).toBe(false))
  })
})
