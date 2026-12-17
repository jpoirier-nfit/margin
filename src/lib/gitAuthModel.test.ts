import { describe, expect, it } from 'vitest'
import { DEFAULT_AUTH, isValidHost, isValidOpRef, loadAuth, parseHosts, signInLabel, toWire } from './gitAuthModel'

describe('isValidHost', () => {
  it('accepts plain lowercase hostnames', () => {
    for (const h of ['github.com', 'git.example.co.uk', 'localhost', 'a-b.example.com']) expect(isValidHost(h)).toBe(true)
  })
  it('rejects scheme, path, port, user, uppercase, spaces and bad labels', () => {
    for (const h of ['', 'GitHub.com', 'https://github.com', 'github.com/x', 'github.com:443', 'u@github.com', '-a.com', 'a..com', 'a b.com', 'a_b.com'])
      expect(isValidHost(h)).toBe(false)
  })
})

describe('parseHosts', () => {
  it('lowercases, trims, dedupes and reports invalid lines', () => {
    expect(parseHosts(' GitHub.com \n\ngithub.com\nhttps://x.com\nok.example.com')).toEqual({
      hosts: ['github.com', 'ok.example.com'],
      invalid: ['https://x.com'],
      tooMany: false,
    })
  })
  it('keeps at most 20 hosts', () => {
    const text = Array.from({ length: 25 }, (_, i) => `h${i}.example.com`).join('\n')
    const r = parseHosts(text)
    expect(r.hosts).toHaveLength(20)
    expect(r.tooMany).toBe(true)
  })
})

describe('isValidOpRef', () => {
  it('needs vault, item and at most two more parts', () => {
    for (const r of ['op://v/i', 'op://v/i/f', 'op://v/i/s/f']) expect(isValidOpRef(r)).toBe(true)
    for (const r of ['', 'op://v', 'op://v//f', 'op://v/i/s/f/x', 'https://v/i', 'op://v/i f', `op://v/${'a'.repeat(200)}`])
      expect(isValidOpRef(r)).toBe(false)
  })
})

describe('loadAuth', () => {
  it('defaults to off with env and gh routes, github.com, and no 1Password', () => {
    expect(loadAuth({})).toEqual(DEFAULT_AUTH)
    expect(DEFAULT_AUTH.enabled).toBe(false)
    expect(DEFAULT_AUTH.hosts).toEqual(['github.com'])
  })
  it('falls back to defaults for corrupt input', () => {
    for (const bad of [null, 'x', 42, [], { enabled: 'yes', env: 1, hosts: 'github.com', opRef: 7 }]) {
      expect(loadAuth(bad)).toEqual(DEFAULT_AUTH)
    }
  })
  it('drops an invalid op reference and the item route with it', () => {
    const a = loadAuth({ op: true, opRef: 'not-a-ref' })
    expect(a.opRef).toBe('')
    expect(a.op).toBe(false)
    expect(loadAuth({ op: true, opRef: ' op://v/i/f ' })).toMatchObject({ op: true, opRef: 'op://v/i/f' })
  })
  it('cleans a saved host list and keeps an emptied one empty', () => {
    expect(loadAuth({ hosts: ['GitHub.com', 'x/y', 5, 'github.com'] }).hosts).toEqual(['github.com'])
    expect(loadAuth({ hosts: [] }).hosts).toEqual([])
  })
})

describe('signInLabel and toWire', () => {
  it('mentions 1Password when the item or the SSH agent route is on', () => {
    expect(signInLabel(DEFAULT_AUTH)).toBe('Sign in')
    expect(signInLabel({ ...DEFAULT_AUTH, sshAgent: true })).toBe('Sign in with 1Password')
    expect(signInLabel({ ...DEFAULT_AUTH, op: true, opRef: 'op://v/i/f' })).toBe('Sign in with 1Password')
    expect(signInLabel({ ...DEFAULT_AUTH, op: true, opRef: '' })).toBe('Sign in')
  })
  it('sends the item route only with a valid reference', () => {
    expect(toWire({ ...DEFAULT_AUTH, op: true, opRef: 'bad' }).op).toBe(false)
  })
})
