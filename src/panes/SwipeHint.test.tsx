import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
const { SwipeLabel } = await import('./SwipeHint')

describe('the swipe label', () => {
  it('sits at its edge and turns solid when letting go would act', () => {
    const hint = { pane: 'viewer', at: 'left', text: 'Back: a.md', solid: false } as const
    expect(renderToStaticMarkup(<SwipeLabel hint={hint} />)).toContain('class="swipe-label left">Back: a.md<')
    expect(renderToStaticMarkup(<SwipeLabel hint={{ ...hint, solid: true }} />)).toContain('class="swipe-label left solid"')
    expect(renderToStaticMarkup(<SwipeLabel hint={null} />)).toBe('')
  })
})
