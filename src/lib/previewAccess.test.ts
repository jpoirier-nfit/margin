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

const { checkPdf, mediaPath, pdfFrameLeft } = await import('./previewAccess')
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

it.each([
  [1, false],
  [2, true],
  [3, true],
])('after %i loads the PDF frame has left the PDF: %s', (loads, left) => {
  expect(pdfFrameLeft(loads)).toBe(left)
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
