import { describe, expect, it } from 'vitest'
import { MAX_HREF_BYTES, normalizePath, resolveLink, shownPath, type LinkTarget } from './mdLinks'

const FROM = '/work/proj/docs/guide.md'
const file = (path: string, line: number | null = null, heading: string | null = null): LinkTarget => ({ kind: 'file', path, line, heading })
const NONE: LinkTarget = { kind: 'none' }

describe('resolveLink', () => {
  it.each<[string, string | undefined, LinkTarget]>([
    ['a sibling with ./', './other.md', file('/work/proj/docs/other.md')],
    ['a bare sibling', 'other.md', file('/work/proj/docs/other.md')],
    ['a parent with ../', '../src/foo.ts', file('/work/proj/src/foo.ts')],
    ['a subfolder', 'sub/dir/file.png', file('/work/proj/docs/sub/dir/file.png')],
    ['.. that climbs out of the root (the caller refuses it)', '../../../etc/passwd', file('/etc/passwd')],
    ['.. past / stays at /', '../../../../../../x', file('/x')],
    ['%20 decoded', 'my%20notes.md', file('/work/proj/docs/my notes.md')],
    ['%2e%2e decoded and climbed', '%2e%2e/%2E%2E/secret', file('/work/secret')],
    ['%23 is a # in the name, not a fragment', 'a%23b.md', file('/work/proj/docs/a#b.md')],
    ['%3F is a ? in the name, not a query', 'a%3Fb.md#L2', file('/work/proj/docs/a?b.md', 2)],
    ['%2F decoded into a separator', 'a%2F..%2F..%2Fb.md', file('/work/proj/b.md')],
    ['duplicate slashes collapsed', 'sub//dir///file.md', file('/work/proj/docs/sub/dir/file.md')],
    ['./ in the middle', 'sub/./file.md', file('/work/proj/docs/sub/file.md')],
    ['a query dropped', 'other.md?plain=1', file('/work/proj/docs/other.md')],
    ['a query dropped before a line', 'other.md?plain=1#L5', file('/work/proj/docs/other.md', 5)],
    ['a line', 'src/a.ts#L42', file('/work/proj/docs/src/a.ts', 42)],
    ['a line range jumps to its first line', 'src/a.ts#L42-L50', file('/work/proj/docs/src/a.ts', 42)],
    ['a GitHub-style short range', 'src/a.ts#L42-50', file('/work/proj/docs/src/a.ts', 42)],
    ['line 0 is no line', 'src/a.ts#L0', file('/work/proj/docs/src/a.ts')],
    ['a lower-case l is a heading, not a line', 'other.md#l10', file('/work/proj/docs/other.md', null, 'l10')],
    ['a heading in another file', 'other.md#set-up', file('/work/proj/docs/other.md', null, 'set-up')],
    ['an encoded heading decoded', 'other.md#caf%C3%A9', file('/work/proj/docs/other.md', null, 'café')],
    ['an empty fragment ignored', 'other.md#', file('/work/proj/docs/other.md')],
    ['an absolute path', '/work/proj/README.md', file('/work/proj/README.md')],
    ['an absolute path normalised', '/work/proj/../proj/./README.md', file('/work/proj/README.md')],
    ['file:///', 'file:///work/proj/a%20b.md#L3', file('/work/proj/a b.md', 3)],
    ['file://localhost/', 'FILE://localhost/work/proj/a.md', file('/work/proj/a.md')],
    ['a trailing slash (a folder)', 'sub/', file('/work/proj/docs/sub')],
    ['unicode', 'café/日本.md', file('/work/proj/docs/café/日本.md')],
    ['a bare colon suffix reads as a scheme', 'a.ts:42', NONE],
    ['a colon suffix after ./ is part of the name', './a.ts:42', file('/work/proj/docs/a.ts:42')],
    ['a backslash is part of the name', 'a\\b.md', file('/work/proj/docs/a\\b.md')],
    ['#L10 is a line in this file', '#L10', file(FROM, 10)],
    ['#heading', '#set-up', { kind: 'heading', fragment: 'set-up' }],
    ['#heading decoded', '#caf%C3%A9', { kind: 'heading', fragment: 'café' }],
    ['http', 'http://example.com/x', { kind: 'web', url: 'http://example.com/x' }],
    ['https', 'https://example.com/x#y', { kind: 'web', url: 'https://example.com/x#y' }],
    ['no href', undefined, NONE],
    ['an empty href', '', NONE],
    ['#', '#', NONE],
    ['a query alone', '?x=1', NONE],
    ['#L0 alone', '#L0', NONE],
    ['mailto', 'mailto:someone@example.com', NONE],
    ['javascript', 'javascript:alert(1)', NONE],
    ['JavaScript in capitals', 'JavaScript:alert(1)', NONE],
    ['data', 'data:text/html,<b>x</b>', NONE],
    ['vbscript', 'vbscript:msgbox(1)', NONE],
    ['an unknown scheme', 'vscode://file/x', NONE],
    ['HTTPS in capitals', 'HTTPS://example.com/x', { kind: 'web', url: 'HTTPS://example.com/x' }],
    ['Http mixed case', 'Http://example.com/', { kind: 'web', url: 'Http://example.com/' }],
    ['the app origin tauri.localhost', 'http://tauri.localhost/', NONE],
    ['the IPC origin', 'http://ipc.localhost/x', NONE],
    ['the asset origin in capitals', 'HTTPS://ASSET.LOCALHOST/x', NONE],
    ['localhost', 'http://localhost:1420/', NONE],
    ['localhost with a trailing dot', 'http://localhost./', NONE],
    ['a web URL with no host', 'http:', NONE],
    ['a host that only contains localhost', 'https://localhost.example.com/', { kind: 'web', url: 'https://localhost.example.com/' }],
    ['a Windows drive path', 'C:\\Users\\x.md', NONE],
    ['a protocol-relative URL', '//example.com/x', NONE],
    ['file: with another host', 'file://example.com/x', NONE],
    ['file: with one slash', 'file:/work/x', NONE],
    ['a broken escape', 'bad%E0%A4%A.md', NONE],
    ['a broken escape in the fragment', 'a.md#%E0%A4%A', NONE],
    ['an encoded NUL', 'a%00.md', NONE],
  ])('%s: %j', (_name, href, want) => {
    expect(resolveLink(href, FROM)).toEqual(want)
  })

  it('a relative link with no viewed file has no base; a heading in the same document still works', () => {
    expect(resolveLink('./other.md', null)).toEqual({ kind: 'no-base' })
    expect(resolveLink('#L3', null)).toEqual({ kind: 'no-base' })
    expect(resolveLink('/abs/x.md', null)).toEqual(file('/abs/x.md'))
    expect(resolveLink('#intro', null)).toEqual({ kind: 'heading', fragment: 'intro' })
  })

  it('a file at / resolves against /', () => {
    expect(resolveLink('x.md', '/README.md')).toEqual(file('/x.md'))
  })

  it(`refuses an href over ${MAX_HREF_BYTES} bytes and accepts one at the bound`, () => {
    const name = (n: number) => 'a'.repeat(n)
    expect(resolveLink(name(MAX_HREF_BYTES), FROM)).toEqual(file(`/work/proj/docs/${name(MAX_HREF_BYTES)}`))
    expect(resolveLink(name(MAX_HREF_BYTES + 1), FROM)).toEqual(NONE)
    expect(resolveLink('é'.repeat(MAX_HREF_BYTES / 2 + 1), FROM)).toEqual(NONE)
  })
})

describe('normalizePath', () => {
  it.each([
    ['/', '/'],
    ['/a/b/../c', '/a/c'],
    ['//a//b/', '/a/b'],
    ['/..', '/'],
    ['/a/./b/.', '/a/b'],
  ])('%j gives %j', (p, want) => expect(normalizePath(p)).toBe(want))
})

describe('shownPath', () => {
  it.each<[string | null, string, string]>([
    ['/work/proj', '/work/proj/docs/a.md', 'docs/a.md'],
    ['/work/proj', '/work/proj', '.'],
    ['/work/proj', '/work/project/a.md', '/work/project/a.md'],
    ['/work/proj', '/etc/passwd', '/etc/passwd'],
    ['/', '/a.md', 'a.md'],
    [null, '/a.md', '/a.md'],
  ])('root %j, %j shows %j', (root, p, want) => expect(shownPath(root, p)).toBe(want))
})
