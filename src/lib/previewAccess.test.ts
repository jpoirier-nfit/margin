import { describe, expect, it, vi } from 'vitest'

const calls: string[] = []
const fake = vi.hoisted(() => ({ dump: '', allow: async (): Promise<string> => '/real/d.pdf', media: async (): Promise<string> => '/real/a.png' }))
vi.mock('./api', () => ({
  api: {
    readHex: async () => (calls.push('readHex'), fake.dump),
    allowPdf: async (p: string) => (calls.push(`allowPdf ${p}`), fake.allow()),
    allowMedia: async () => fake.media(),
    pdfUrl: (p: string) => `margin-pdf://localhost/${encodeURIComponent(p)}`,
  },
}))

const { checkPdf, mediaAnswer, mediaPath, pdfWrapper } = await import('./previewAccess')
const isPdf = (d: string) => d === 'pdf'

describe('checkPdf', () => {
  it('lets the frame show a PDF only after allowPdf, at the path it returns', async () => {
    calls.length = 0
    fake.dump = 'pdf'
    fake.allow = async () => '/real/d.pdf'
    expect(await checkPdf('/r/link.pdf', 4, isPdf)).toEqual({ kind: 'pdf', src: 'margin-pdf://localhost/%2Freal%2Fd.pdf?v=4' })
    expect(calls).toEqual(['readHex', 'allowPdf /r/link.pdf'])
  })

  it('shows a file that is not a PDF as text and asks nothing', async () => {
    calls.length = 0
    fake.dump = 'html'
    expect(await checkPdf('/r/x.pdf', 0, isPdf)).toEqual({ kind: 'text' })
    expect(calls).toEqual(['readHex'])
  })

  it('says a PDF the backend refuses cannot be shown, not that it is text', async () => {
    fake.dump = 'pdf'
    fake.allow = async () => {
      throw 'not a regular file'
    }
    expect(await checkPdf('/r/x.pdf', 0, isPdf)).toEqual({ kind: 'refused', reason: 'not a regular file' })
  })
})

describe('pdfWrapper', () => {
  it('frames the PDF in a document whose policy, first, loads margin-pdf://localhost frames only and runs no script', () => {
    const doc = pdfWrapper('margin-pdf://localhost/%2Fr%2Fd.pdf?v=1')
    expect(doc.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src margin-pdf://localhost; script-src 'none'">`)).toBe(true)
    expect(doc).toContain('<iframe src="margin-pdf://localhost/%2Fr%2Fd.pdf?v=1"></iframe>')
    expect(doc).not.toContain('<script')
  })

  it('keeps the address inside its attribute', () => {
    expect(pdfWrapper('margin-pdf://localhost/a"><script>x</script>&b')).toContain('<iframe src="margin-pdf://localhost/a&quot;><script>x</script>&amp;b"></iframe>')
  })
})

describe('mediaPath', () => {
  it('is the canonical path the backend allowed, or false when it refuses', async () => {
    fake.media = async () => '/real/a.png'
    expect(await mediaPath('/r/link.png')).toBe('/real/a.png')
    fake.media = async () => {
      throw 'not an image, video or audio file'
    }
    expect(await mediaPath('/r/notes.png')).toBe(false)
  })
})

describe('mediaAnswer', () => {
  it.each([
    ['the canonical path the backend returned', { path: '/r/link.png', named: '/real/a.png' }, '/r/link.png', '/real/a.png'],
    ['false when the backend refused', { path: '/r/x.png', named: false }, '/r/x.png', false],
    ['null while only another path has an answer', { path: '/r/old.png', named: '/r/old.png' }, '/r/new.png', null],
    ['null before any answer', null, '/r/a.png', null],
  ] as [string, { path: string; named: string | false } | null, string, string | false | null][])('is %s', (_, answer, path, want) => {
    expect(mediaAnswer(answer, path)).toBe(want)
  })
})
