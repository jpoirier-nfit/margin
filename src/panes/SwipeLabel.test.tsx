import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SwipeView } from '../lib/swipe'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }))
const { follow, SwipeLabel } = await import('./SwipeLabel')

const html = (view: SwipeView | null) => renderToStaticMarkup(<SwipeLabel view={view} />)

describe('the label of a swipe', () => {
  it('says where it goes, and is solid only once letting go acts', () => {
    expect(html({ kind: 'back', name: 'a.md', ready: false })).toContain('<span class="swipe-label back">Back: a.md</span>')
    expect(html({ kind: 'forward', name: 'b.md', ready: true })).toContain('<span class="swipe-label forward ready">Forward: b.md</span>')
    expect(html({ kind: 'close', pull: 20, ready: false })).toContain('<span class="swipe-label close">Pull to close</span>')
    expect(html({ kind: 'close', pull: 48, ready: true })).toContain('<span class="swipe-label close ready">Let go to close</span>')
    expect(html(null)).toBe('')
  })

  it('the page follows a pull and goes back after it; a sideways swipe does not move it', () => {
    const el = { style: { transform: '' } }
    const undo = follow(el as never, { kind: 'close', pull: 30, ready: false })
    expect(el.style.transform).toBe('translateY(30px)')
    undo?.()
    expect(el.style.transform).toBe('')
    follow(el as never, { kind: 'back', name: 'a.md', ready: true })
    expect(el.style.transform).toBe('')
  })
})
