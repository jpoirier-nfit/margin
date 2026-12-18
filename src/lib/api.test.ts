import { beforeEach, describe, expect, it, vi } from 'vitest'

const core = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]) => '/canonical'),
  convertFileSrc: vi.fn((p: string, protocol = 'asset') => `${protocol}://localhost/${encodeURIComponent(p)}`),
}))
vi.mock('@tauri-apps/api/core', () => core)

const { api } = await import('./api')

beforeEach(() => {
  core.invoke.mockClear()
  core.convertFileSrc.mockClear()
})

describe('the preview addresses and their permission commands', () => {
  it('frames a PDF through margin-pdf and shows media through the asset protocol', () => {
    expect(api.pdfUrl('/r/a b.pdf')).toBe('margin-pdf://localhost/%2Fr%2Fa%20b.pdf')
    expect(core.convertFileSrc).toHaveBeenLastCalledWith('/r/a b.pdf', 'margin-pdf')
    expect(api.assetUrl('/r/a.png')).toBe('asset://localhost/%2Fr%2Fa.png')
  })

  it.each([
    ['allowMedia', 'allow_media'],
    ['allowPdf', 'allow_pdf'],
  ] as const)('%s asks the backend with %s and returns the path it names', async (fn, cmd) => {
    expect(await api[fn]('/r/link.png')).toBe('/canonical')
    expect(core.invoke).toHaveBeenCalledWith(cmd, { path: '/r/link.png' })
  })
})
