/**
 * The https URL to fetch for a Markdown image that lives on the web, or null for one that does not
 * (relative, absolute path, asset:, data:, blob:, empty). Matching follows how a browser parses the
 * src: tabs and newlines are dropped, the scheme is case-insensitive, and backslashes count as
 * slashes. http:// and protocol-relative sources are fetched over https, the only remote scheme the
 * CSP's img-src allows.
 */
export function remoteImageUrl(src: string | undefined): string | null {
  const s = (src ?? '').replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '')
  const web = /^https?:[\\/]*(.*)$/is.exec(s) ?? /^[\\/]{2,}(.*)$/s.exec(s)
  return web ? `https://${web[1]}` : null
}
