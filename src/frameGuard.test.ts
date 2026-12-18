import { describe, expect, it, vi } from 'vitest'
import { isFramed, refuseToRunInAFrame } from './frameGuard'

describe('refuseToRunInAFrame', () => {
  it('stops and clears the page inside a frame', () => {
    const clear = vi.fn()
    const frame = { self: {}, top: {} }
    expect(isFramed(frame)).toBe(true)
    expect(() => refuseToRunInAFrame(frame, clear)).toThrow('does not run inside a frame')
    expect(clear).toHaveBeenCalledOnce()
  })

  it('lets the window itself and a test run go on', () => {
    const clear = vi.fn()
    const w = { self: null as unknown, top: null as unknown }
    w.self = w
    w.top = w
    expect(() => refuseToRunInAFrame(w, clear)).not.toThrow()
    expect(() => refuseToRunInAFrame(undefined, clear)).not.toThrow()
    expect(clear).not.toHaveBeenCalled()
  })

  it('is the first thing main.tsx imports', async () => {
    // @ts-expect-error type error without @types/node package
    const { readFileSync } = await import('node:fs')
    const main = readFileSync(new URL('./main.tsx', import.meta.url), 'utf8')
    expect(main.split('\n')[0]).toBe("import './frameGuard'")
  })
})
