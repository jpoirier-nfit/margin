import { describe, expect, it, vi } from 'vitest'

const calls: string[] = []
const fake = vi.hoisted(() => ({ dump: '', allow: async (): Promise<string> => '/real/d.pdf' }))
vi.mock('./api', () => ({
  api: {
    readHex: async () => (calls.push('readHex'), fake.dump),
    allowPdf: async (p: string) => (calls.push(`allowPdf ${p}`), fake.allow()),
  },
}))

const { checkPdf, pdfFrameLeft } = await import('./previewAccess')
const isPdf = (d: string) => d === 'pdf'

describe('checkPdf', () => {
  it('lets the frame show a PDF only after allowPdf, at the path it returns', async () => {
    calls.length = 0
    fake.dump = 'pdf'
    fake.allow = async () => '/real/d.pdf'
    expect(await checkPdf('/r/link.pdf', isPdf)).toEqual({ kind: 'pdf', named: '/real/d.pdf' })
    expect(calls).toEqual(['readHex', 'allowPdf /r/link.pdf'])
  })

  it('shows a file that is not a PDF as text and asks nothing', async () => {
    calls.length = 0
    fake.dump = 'html'
    expect(await checkPdf('/r/x.pdf', isPdf)).toEqual({ kind: 'text' })
    expect(calls).toEqual(['readHex'])
  })

  it('says a PDF the backend refuses cannot be shown, not that it is text', async () => {
    fake.dump = 'pdf'
    fake.allow = async () => {
      throw 'not a regular file'
    }
    expect(await checkPdf('/r/x.pdf', isPdf)).toEqual({ kind: 'refused', reason: 'not a regular file' })
  })
})

it.each([
  [1, false],
  [2, true],
  [3, true],
])('after %i loads the PDF frame has left the PDF: %s', (loads, left) => {
  expect(pdfFrameLeft(loads)).toBe(left)
})
