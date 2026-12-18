import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const allowMedia = vi.fn(async () => undefined)
vi.mock('../lib/api', () => ({
  api: { assetUrl: (p: string) => `asset://localhost/${p}`, pdfUrl: (p: string) => `margin-pdf://localhost/${p}`, allowMedia },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

const { Body } = await import('./ViewerPane')
const { pdfFrameSrc } = await import('../lib/previewAccess')

describe('the preview and the asset protocol', () => {
  it.each(['/r/a.png', '/r/b.mp4', '/r/c.mp3'])('names no asset URL for %s before the backend allows it', (path) => {
    const html = renderToStaticMarkup(<Body path={path} rev={0} />)
    expect(html).toContain('Loading')
    expect(html).not.toContain('asset:')
  })

  it('never frames a PDF through the asset protocol', () => {
    expect(renderToStaticMarkup(<Body path="/r/d.pdf" rev={0} />)).not.toContain('asset:')
    expect(pdfFrameSrc('/r/d.pdf', 3)).toBe('margin-pdf://localhost//r/d.pdf?v=3')
  })
})
