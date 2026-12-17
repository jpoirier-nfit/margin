import { describe, expect, it } from 'vitest'
import { remoteImageUrl } from './remoteImage'

describe('remoteImageUrl', () => {
  it.each([
    ['https://example.com/a.png', 'https://example.com/a.png'],
    ['http://example.com/a.png', 'https://example.com/a.png'],
    ['HTTPS://Example.com/a.png', 'https://Example.com/a.png'],
    ['//example.com/a.png', 'https://example.com/a.png'],
    ['\\\\example.com/a.png', 'https://example.com/a.png'],
    ['/\\example.com/a.png', 'https://example.com/a.png'],
    ['https:\\\\example.com/a.png', 'https://example.com/a.png'],
    ['https:example.com/a.png', 'https://example.com/a.png'],
    ['  https://example.com/a.png', 'https://example.com/a.png'],
    ['ht\ttps://example.com/a.png', 'https://example.com/a.png'],
  ])('treats %j as remote', (src, url) => {
    expect(remoteImageUrl(src)).toBe(url)
  })

  it.each([
    'img/a.png',
    './a.png',
    '../docs/a.png',
    '/abs/a.png',
    'asset://localhost/%2Fa.png',
    'data:image/png;base64,AAAA',
    'blob:tauri://localhost/123',
    'https-notes/a.png',
    '',
    undefined,
  ])('treats %j as local', (src) => {
    expect(remoteImageUrl(src)).toBeNull()
  })
})
