import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agoText, aiActive, getActivity, noteActivity, onActivity, presenceOf, received, tickEverySecond, type Activity,
} from './presence'

const record = (over: Partial<Activity> = {}): Activity => ({
  lastCall: 'margin_get_state', lastAtMs: Date.UTC(2026, 11, 18, 12), ageMs: 0, calls: 1, activeSecs: 60, connectedSecs: 300, ...over,
})

let perf = 0
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  perf = 1_000_000
  vi.spyOn(performance, 'now').mockImplementation(() => perf)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('presenceOf on the monotonic clock', () => {
  it.each([
    [0, 'active', 0],
    [59.999, 'active', 59],
    [60, 'connected', 60],
    [299.999, 'connected', 299],
    [300, 'idle', 300],
    [3 * 3600, 'idle', 3 * 3600],
  ] as const)('%s s after the last call is %s', (secs, kind, age) => {
    const seen = received(record(), 0)
    expect(presenceOf(seen, secs * 1000)).toEqual({ kind, ageSecs: age })
  })

  it('counts the age the backend reported at receipt', () => {
    const seen = received(record({ ageMs: 59_000 }), 0)
    expect(presenceOf(seen, 999).kind).toBe('active')
    expect(presenceOf(seen, 1_000).kind).toBe('connected')
  })

  it('is not connected before any call', () => {
    expect(presenceOf(null, 5)).toEqual({ kind: 'none', ageSecs: null })
    expect(presenceOf(received(record({ calls: 0, ageMs: null, lastAtMs: null, lastCall: null }), 0), 5).kind).toBe('none')
  })

  it('takes both windows from the record the backend sends', () => {
    const short = received(record({ activeSecs: 10, connectedSecs: 20 }), 0)
    expect(presenceOf(short, 9_000).kind).toBe('active')
    expect(presenceOf(short, 10_000).kind).toBe('connected')
    expect(presenceOf(short, 20_000).kind).toBe('idle')
  })
})

describe('the activity store', () => {
  it('is active for 60 seconds after a call and not after', () => {
    noteActivity(record({ calls: 10 }))
    perf += 59_000
    expect(aiActive()).toBe(true)
    perf += 1_000
    expect(aiActive()).toBe(false)
  })

  it('a wall clock set back an hour does not keep the AI active', () => {
    noteActivity(record({ calls: 11 }))
    vi.setSystemTime(Date.now() - 3600_000)
    perf += 61_000
    expect(aiActive()).toBe(false)
  })

  it('a wall clock set forward does not end the active window early', () => {
    noteActivity(record({ calls: 12 }))
    vi.setSystemTime(Date.now() + 3600_000)
    perf += 1_000
    expect(aiActive()).toBe(true)
  })

  it('ignores a record older than the one it has, and tells subscribers about each new one', () => {
    const heard = vi.fn()
    const off = onActivity(heard)
    noteActivity(record({ calls: 20, lastCall: 'margin_open_file' }))
    noteActivity(record({ calls: 19, lastCall: 'ping' }))
    noteActivity(null)
    expect(getActivity()?.lastCall).toBe('margin_open_file')
    expect(heard).toHaveBeenCalledTimes(1)
    off()
    noteActivity(record({ calls: 21 }))
    expect(heard).toHaveBeenCalledTimes(1)
  })
})

describe('tickEverySecond', () => {
  it('reads the clock at once and every second while on, and stops on cleanup', () => {
    const tick = vi.fn()
    const stop = tickEverySecond(true, tick)
    expect(tick).toHaveBeenLastCalledWith(perf)
    perf += 1000
    vi.advanceTimersByTime(1000)
    perf += 1000
    vi.advanceTimersByTime(1000)
    expect(tick).toHaveBeenCalledTimes(3)
    expect(tick).toHaveBeenLastCalledWith(perf)
    stop?.()
    vi.advanceTimersByTime(5000)
    expect(tick).toHaveBeenCalledTimes(3)
  })

  it('does nothing while off', () => {
    const tick = vi.fn()
    expect(tickEverySecond(false, tick)).toBeUndefined()
    vi.advanceTimersByTime(5000)
    expect(tick).not.toHaveBeenCalled()
  })
})

describe('agoText', () => {
  it.each([[0, '0s ago'], [59, '59s ago'], [60, '1m ago'], [3599, '59m ago'], [3600, '1h ago']] as const)('%s', (s, want) => {
    expect(agoText(s)).toBe(want)
  })
})
