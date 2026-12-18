import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agoText, aiActive, getActivity, noteActivity, presenceOf, type Activity } from './presence'

const T0 = Date.UTC(2026, 11, 18, 12, 0, 0)
const call = (over: Partial<Activity> = {}): Activity => ({
  lastCall: 'margin_get_state', lastAtMs: T0, calls: 1, activeSecs: 60, connectedSecs: 300, ...over,
})
const at = (secs: number) => T0 + secs * 1000

describe('presenceOf with a fake clock', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it.each([
    [0, 'active', 0],
    [59.999, 'active', 59],
    [60, 'connected', 60],
    [299.999, 'connected', 299],
    [300, 'idle', 300],
    [3 * 3600, 'idle', 3 * 3600],
  ] as const)('%s s after the last call is %s', (secs, kind, age) => {
    vi.setSystemTime(at(secs))
    expect(presenceOf(call(), Date.now())).toEqual({ kind, ageSecs: age })
  })

  it('is not connected before any call, whatever the clock says', () => {
    vi.setSystemTime(at(5))
    expect(presenceOf(null, Date.now())).toEqual({ kind: 'none', ageSecs: null })
    expect(presenceOf(call({ calls: 0, lastAtMs: null, lastCall: null }), Date.now()).kind).toBe('none')
  })

  it('takes both windows from the record the backend sends', () => {
    const short = call({ activeSecs: 10, connectedSecs: 20 })
    expect(presenceOf(short, at(9)).kind).toBe('active')
    expect(presenceOf(short, at(10)).kind).toBe('connected')
    expect(presenceOf(short, at(20)).kind).toBe('idle')
  })

  it('reads a call stamped slightly ahead of the local clock as just now', () => {
    expect(presenceOf(call(), at(-2))).toEqual({ kind: 'active', ageSecs: 0 })
  })
})

describe('aiActive and the activity store', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is active for 60 seconds after a call and not after', () => {
    noteActivity(call({ calls: 10 }))
    vi.setSystemTime(at(59))
    expect(aiActive()).toBe(true)
    vi.setSystemTime(at(60))
    expect(aiActive()).toBe(false)
  })

  it('ignores a record older than the one it has', () => {
    noteActivity(call({ calls: 20, lastCall: 'margin_open_file' }))
    noteActivity(call({ calls: 19, lastCall: 'ping' }))
    expect(getActivity()?.lastCall).toBe('margin_open_file')
    noteActivity(null)
    expect(getActivity()?.calls).toBe(20)
  })
})

describe('agoText', () => {
  it.each([[0, '0s ago'], [59, '59s ago'], [60, '1m ago'], [3599, '59m ago'], [3600, '1h ago']] as const)('%s', (s, want) => {
    expect(agoText(s)).toBe(want)
  })
})
