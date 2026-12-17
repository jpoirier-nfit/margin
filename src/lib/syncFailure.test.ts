import { describe, expect, it } from 'vitest'
import { backoffMs, hintParts, isAlarming, toSyncFailure } from './syncFailure'

describe('backoffMs', () => {
  it('waits 30 minutes after a login problem and a gone remote', () => {
    expect(backoffMs('auth_required')).toBe(30 * 60_000)
    expect(backoffMs('remote_gone')).toBe(30 * 60_000)
  })
  it('retries offline and unexplained failures after a minute', () => {
    expect(backoffMs('offline')).toBe(60_000)
    expect(backoffMs('other')).toBe(60_000)
  })
  it('waits five minutes after a timeout', () => {
    expect(backoffMs('timeout')).toBe(5 * 60_000)
  })
})

describe('isAlarming', () => {
  it('is true only for other', () => {
    expect(['auth_required', 'offline', 'remote_gone', 'timeout'].some((k) => isAlarming(k as never))).toBe(false)
    expect(isAlarming('other')).toBe(true)
  })
})

describe('toSyncFailure', () => {
  it('passes a backend failure through', () => {
    const f = { kind: 'offline', message: 'm', hint: 'h', raw: 'r' }
    expect(toSyncFailure(f)).toEqual(f)
  })
  it('turns a plain string into an other failure that keeps the text', () => {
    const f = toSyncFailure('boom')
    expect(f.kind).toBe('other')
    expect(f.raw).toBe('boom')
  })
  it('turns an unknown kind or garbage into an other failure', () => {
    expect(toSyncFailure({ kind: 'weird', message: 'm' }).kind).toBe('other')
    expect(toSyncFailure(null).kind).toBe('other')
    expect(toSyncFailure(new Error('x')).raw).toBe('x')
  })
})

describe('hintParts', () => {
  it('marks backtick spans as copyable commands', () => {
    expect(hintParts('Run `git fetch` once, or `git remote -v`.')).toEqual([
      { text: 'Run ', code: false },
      { text: 'git fetch', code: true },
      { text: ' once, or ', code: false },
      { text: 'git remote -v', code: true },
      { text: '.', code: false },
    ])
  })
  it('returns plain text as one part and nothing for an empty hint', () => {
    expect(hintParts('Try again.')).toEqual([{ text: 'Try again.', code: false }])
    expect(hintParts('')).toEqual([])
  })
})
