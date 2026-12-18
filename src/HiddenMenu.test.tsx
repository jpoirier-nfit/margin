import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { defaultHidden } from './lib/hidden'

vi.mock('./lib/hiddenStore', () => ({ useHidden: defaultHidden, setHidden: () => undefined }))

const { HiddenMenu } = await import('./HiddenMenu')

describe('HiddenMenu', () => {
  it('leaves what the tree shows to the options menu switch in its help text', () => {
    const html = renderToStaticMarkup(<HiddenMenu />)
    expect(html).not.toContain('stay in the tree')
    expect(html).not.toContain('Show hidden files in the tree')
    expect(html).toContain('a line of only * and ? is ignored')
  })
})
