/** Settings for signing in to a remote that needs a login. Pure: validation, defaults, the wire shape. */

export interface GitAuth {
  /** The automatic first try after a failed manual update. The Sign in button works whatever this says. */
  enabled: boolean
  env: boolean
  gh: boolean
  op: boolean
  sshAgent: boolean
  opRef: string
  hosts: string[]
}

export const DEFAULT_HOSTS = ['github.com']
export const MAX_HOSTS = 20
export const MAX_OP_REF = 200

export const DEFAULT_AUTH: GitAuth = {
  enabled: false,
  env: true,
  gh: true,
  op: false,
  sshAgent: false,
  opRef: '',
  hosts: DEFAULT_HOSTS,
}

export type RouteId = 'env' | 'gh' | 'op' | 'ssh_agent'

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** A plain lowercase hostname: no scheme, path, port or user name. */
export function isValidHost(h: string): boolean {
  return h.length > 0 && h.length <= 253 && h.split('.').every((l) => LABEL.test(l))
}

/** `op://vault/item[/section]/field`, at most 200 characters, no whitespace. */
export function isValidOpRef(r: string): boolean {
  return r.length <= MAX_OP_REF && /^op:\/\/[^/\s]+\/[^/\s]+(\/[^/\s]+)?(\/[^/\s]+)?$/.test(r)
}

/** Lines of the host editor to a clean list; `invalid` holds the lines that were dropped. */
export function parseHosts(text: string): { hosts: string[]; invalid: string[]; tooMany: boolean } {
  const hosts: string[] = []
  const invalid: string[] = []
  let tooMany = false
  for (const line of text.split('\n')) {
    const h = line.trim().toLowerCase()
    if (!h) continue
    if (!isValidHost(h)) invalid.push(line.trim())
    else if (hosts.includes(h)) continue
    else if (hosts.length >= MAX_HOSTS) tooMany = true
    else hosts.push(h)
  }
  return { hosts, invalid, tooMany }
}

const flag = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)

/** Reads saved settings; any field that is missing or wrong falls back to its default. */
export function loadAuth(raw: unknown): GitAuth {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const ref = typeof o.opRef === 'string' ? o.opRef.trim() : ''
  const opRef = isValidOpRef(ref) ? ref : ''
  const hosts = Array.isArray(o.hosts)
    ? parseHosts(o.hosts.filter((h): h is string => typeof h === 'string').join('\n')).hosts
    : DEFAULT_HOSTS
  return {
    enabled: flag(o.enabled, DEFAULT_AUTH.enabled),
    env: flag(o.env, DEFAULT_AUTH.env),
    gh: flag(o.gh, DEFAULT_AUTH.gh),
    op: opRef ? flag(o.op, DEFAULT_AUTH.op) : false,
    sshAgent: flag(o.sshAgent, DEFAULT_AUTH.sshAgent),
    opRef,
    hosts,
  }
}

/** True when a 1Password route (the item or the SSH agent) is switched on. */
export const usesOnePassword = (a: GitAuth) => (a.op && isValidOpRef(a.opRef)) || a.sshAgent

export const signInLabel = (a: GitAuth) => (usesOnePassword(a) ? 'Sign in with 1Password' : 'Sign in')

/** What the backend receives; it validates again. */
export function toWire(a: GitAuth) {
  return { env: a.env, gh: a.gh, op: a.op && isValidOpRef(a.opRef), sshAgent: a.sshAgent, opRef: a.opRef, hosts: a.hosts }
}

export type GitAuthWire = ReturnType<typeof toWire>
