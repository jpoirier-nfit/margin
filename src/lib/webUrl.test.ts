import { describe, expect, it } from 'vitest'
import cases from './webUrlCases.json'
import { checkWebUrl, MAX_WEB_URL_CHARS } from './webUrl'

describe('checkWebUrl', () => {
  it.each(cases)('$url -> ok $ok (the cases web_pane.rs runs too)', ({ url, ok, normalized }: { url: string; ok: boolean; normalized?: string }) => {
    const got = checkWebUrl(url)
    expect(got.ok).toBe(ok)
    if (got.ok && normalized) expect(got.url).toBe(normalized)
    if (!got.ok) expect(got.reason).not.toBe('')
  })

  it('refuses a value that is not a string', () => {
    for (const v of [undefined, null, 42, {}, ['http://localhost/']]) expect(checkWebUrl(v).ok).toBe(false)
  })

  it('refuses an address past the length cap and allows one at it', () => {
    const at = 'http://localhost/' + 'a'.repeat(MAX_WEB_URL_CHARS - 'http://localhost/'.length)
    expect(checkWebUrl(at).ok).toBe(true)
    expect(checkWebUrl(at + 'a').ok).toBe(false)
  })

  it("refuses Margin's own origin, so a pane never frames the app in dev mode", () => {
    expect(checkWebUrl('http://localhost:1420/', 'http://localhost:1420')).toEqual({ ok: false, reason: "Margin's own address cannot be shown in a pane." })
    expect(checkWebUrl('http://localhost:1420/x', 'http://localhost:1420').ok).toBe(false)
    expect(checkWebUrl('http://localhost:1421/', 'http://localhost:1420').ok).toBe(true)
    expect(checkWebUrl('http://127.0.0.1:1420/', 'http://localhost:1420').ok).toBe(true)
    expect(checkWebUrl('http://localhost:1420/', 'tauri://localhost').ok).toBe(true)
  })

  it('names the reason for each kind of refusal', () => {
    const reason = (u: string) => {
      const r = checkWebUrl(u)
      return r.ok ? null : r.reason
    }
    expect(reason('file:///etc/passwd')).toMatch(/http:\/\/ and https:\/\//)
    expect(reason('http://127.0.0.1@evil.example/')).toMatch(/127\.0\.0\.1, localhost and \[::1\]/)
    expect(reason('http://localhost:0/')).toMatch(/port/)
    expect(reason('http://localhost:65536/')).toMatch(/port/)
    expect(reason('http://localhost/ x')).toMatch(/space/)
  })
})
