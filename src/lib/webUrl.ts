/**
 * The one check for an address a web pane may show. `web_pane::check_url` in `src-tauri/src/web_pane.rs` is the same
 * rule in Rust (the navigation guard and the server probe use it), and both run the cases in `webUrlCases.json`.
 *
 * Allowed: `http://` or `https://`, lowercase, to `127.0.0.1`, `localhost` or `[::1]`, with an optional port from 1 to
 * 65535 written without leading zeros, then any path, query and fragment. Written exactly like that and nothing else:
 * no user name, no other spelling of an address (`0x7f.1`, `2130706433`, `[::ffff:127.0.0.1]`, `localhost.`), no
 * whitespace, control character, backslash or non-ASCII character anywhere.
 */

export const MAX_WEB_URL_CHARS = 2048
const HOSTS = ['127.0.0.1', 'localhost', '[::1]']

export type WebUrlCheck = { ok: true; url: string } | { ok: false; reason: string }

const refuse = (reason: string): WebUrlCheck => ({ ok: false, reason })

/** `appOrigin` is Margin's own origin (`window.location.origin`): a pane never shows Margin itself. */
export function checkWebUrl(raw: unknown, appOrigin?: string): WebUrlCheck {
  if (typeof raw !== 'string' || raw.length === 0) return refuse('Enter an address.')
  if (raw.length > MAX_WEB_URL_CHARS) return refuse(`The address is longer than ${MAX_WEB_URL_CHARS} characters.`)
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i)
    if (c <= 0x20 || c >= 0x7f || c === 0x5c)
      return refuse('The address has a space, a control character, a backslash or a non-ASCII character.')
  }
  const scheme = raw.startsWith('http://') ? 'http://' : raw.startsWith('https://') ? 'https://' : null
  if (!scheme) return refuse('Only http:// and https:// addresses are allowed, written in lowercase.')
  const rest = raw.slice(scheme.length)
  const end = rest.search(/[/?#]/)
  const authority = end === -1 ? rest : rest.slice(0, end)
  const colon = authority.startsWith('[') ? authority.indexOf(':', authority.indexOf(']')) : authority.indexOf(':')
  const host = colon === -1 ? authority : authority.slice(0, colon)
  if (!HOSTS.includes(host)) return refuse('Only 127.0.0.1, localhost and [::1] are allowed.')
  if (colon !== -1) {
    const port = authority.slice(colon + 1)
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return refuse('The port must be a number from 1 to 65535.')
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return refuse('The address cannot be read.')
  }
  if (parsed.username !== '' || parsed.password !== '' || !HOSTS.includes(parsed.hostname)) return refuse('Only 127.0.0.1, localhost and [::1] are allowed.')
  if (appOrigin !== undefined && parsed.origin === appOrigin) return refuse("Margin's own address cannot be shown in a pane.")
  return { ok: true, url: parsed.href }
}
