import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({ api: { assetUrl: (p: string) => `asset://localhost/${p}` } }))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined }))
vi.mock('../lib/previewAccess', () => ({ useMediaPath: (p: string) => (p.includes('refused') ? false : `/real${p}`) }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

const { Body } = await import('./ViewerPane')

it('shows a refused media file as unavailable and names no asset URL', () => {
  const html = renderToStaticMarkup(<Body path="/r/refused.png" rev={0} />)
  expect(html).toContain('This file cannot be shown.')
  expect(html).not.toContain('asset:')
})

it('names the canonical path the backend allowed, not the path in the tree', () => {
  const html = renderToStaticMarkup(<Body path="/r/link.png" rev={2} />)
  expect(html).toContain('src="asset://localhost//real/r/link.png?v=2"')
})

it('opening an image again uses a new address, so a change made while it was closed shows', () => {
  const at = (opened: number) => renderToStaticMarkup(<Body path="/r/link.png" rev={0} opened={opened} />)
  expect(at(7)).toContain('src="asset://localhost//real/r/link.png?v=7-0"')
  expect(at(8)).toContain('src="asset://localhost//real/r/link.png?v=8-0"')
})
