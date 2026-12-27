/**
 * The one check for an address a web pane may show. `web_pane::check_url` in `src-tauri/src/web_pane.rs` is the same
 * rule in Rust (the navigation guard and the server probe use it), and both run the cases in `webUrlCases.json`.
 *
 * Allowed: `http://` or `https://`, lowercase, to `127.0.0.1` or `localhost`, with an optional port from 1 to
 * 65535 written without leading zeros, then any path, query and fragment. Written exactly like that and nothing else:
 * no user name, no other spelling of an address (`0x7f.1`, `2130706433`, `[::ffff:127.0.0.1]`, `localhost.`), no
 * whitespace, control character, backslash or non-ASCII character anywhere.
 */

export const MAX_WEB_URL_CHARS = 2048
const HOSTS = ['127.0.0.1', 'localhost']

export type WebUrlCheck = { ok: true; url: string } | { ok: false; reason: string }

const refuse = (reason: string): WebUrlCheck => ({ ok: false, reason })

const OTHER_HOST = 'Web panes open only pages on this Mac. Use your browser for this one.'
const NOT_WEB = 'That is not a web page address.'
const CREDENTIALS = 'Take the name and password out of the address.'

/** Starts like a web address (`http:`, `//`) or with an allowed host missing its scheme (`localhost:8080`). */
const NEARLY_WEB = /^(?:https?:|\/\/|(?:localhost|127\.0\.0\.1)(?:[:/?#]|$))/i
/** Starts with a dotted host name and no scheme (`example.com:8080/x`). */
const BARE_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[:/?#]|$)/i

/** Why text that does not start like a web address is refused, or null when it does and a closer reason fits. */
function notWebReason(raw: string): string | null {
  const text = raw.trim()
  if (NEARLY_WEB.test(text)) return null
  return BARE_HOST.test(text) ? OTHER_HOST : NOT_WEB
}

/** A backslash or non-ASCII character before the first `/`, `?` or `#`: a host made to look like another. */
const LOOKALIKE_HOST = /^https?:\/\/[^/?#]*[\\\u0080-\uffff]/

/** Why `authority`, whose host is not an allowed one as written, is refused: a user name before an allowed host, or another host. */
function hostReason(authority: string): string {
  const at = authority.lastIndexOf('@')
  return at !== -1 && HOSTS.includes(authority.slice(at + 1).split(':')[0]) ? CREDENTIALS : OTHER_HOST
}

/** `appOrigin` is Margin's own origin (`window.location.origin`): a pane never shows Margin itself. */
export function checkWebUrl(raw: unknown, appOrigin?: string): WebUrlCheck {
  if (typeof raw !== 'string' || raw.length === 0) return refuse('Enter an address.')
  if (raw.length > MAX_WEB_URL_CHARS) return refuse(`The address is longer than ${MAX_WEB_URL_CHARS} characters.`)
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i)
    if (c <= 0x20 || c >= 0x7f || c === 0x5c) {
      const notWeb = notWebReason(raw)
      if (notWeb) return refuse(notWeb)
      if (LOOKALIKE_HOST.test(raw)) return refuse(OTHER_HOST)
      return refuse('The address has a space, a control character, a backslash or a non-ASCII character.')
    }
  }
  const scheme = raw.startsWith('http://') ? 'http://' : raw.startsWith('https://') ? 'https://' : null
  if (!scheme) return refuse(notWebReason(raw) ?? 'Only http:// and https:// addresses are allowed, written in lowercase.')
  const rest = raw.slice(scheme.length)
  const end = rest.search(/[/?#]/)
  const authority = end === -1 ? rest : rest.slice(0, end)
  const colon = authority.indexOf(':')
  const host = colon === -1 ? authority : authority.slice(0, colon)
  if (!HOSTS.includes(host)) return refuse(hostReason(authority))
  if (colon !== -1) {
    const port = authority.slice(colon + 1)
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535)
      return refuse(port.includes('@') ? hostReason(authority) : 'The port must be a number from 1 to 65535.')
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return refuse('The address cannot be read.')
  }
  if (parsed.username !== '' || parsed.password !== '' || !HOSTS.includes(parsed.hostname)) return refuse(hostReason(authority))
  if (appOrigin !== undefined && parsed.origin === appOrigin) return refuse("Margin's own address cannot be shown in a pane.")
  return { ok: true, url: parsed.href }
}
