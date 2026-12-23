import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const pins = vi.hoisted(() => [] as string[])
const unpin = vi.hoisted(() => vi.fn((p: string) => void pins.splice(pins.indexOf(p), 1)))
const pin = vi.hoisted(() => vi.fn((p: string) => void pins.push(p)))
const closeFileTab = vi.fn()
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn() }))
vi.mock('./lib/store', () => ({
  claimFileTab: vi.fn(), closeAllTabs: vi.fn(), closeFileTab, closeOtherTabs: vi.fn(), getApp: vi.fn(), openFile: vi.fn(),
  pin, reorderTab: vi.fn(), unpin, useApp: vi.fn(),
}))

const { tabMenuItems, ViewerTabs } = await import('./ViewerTabs')
const { useApp } = await import('./lib/store')

describe('tab right-click menu', () => {
  const labels = (pinned: string[]) => tabMenuItems('/a/one.md', pinned).map((i) => i.label)

  it('has Unpin and no Pin or Close on a pinned tab, and Unpin unpins without closing the tab', () => {
    expect(labels(['/a/one.md'])).toEqual(['Unpin', 'Close others', 'Close all', 'Copy path', 'Reveal'])
    tabMenuItems('/a/one.md', ['/a/one.md']).find((i) => i.label === 'Unpin')!.run()
    expect(unpin).toHaveBeenCalledWith('/a/one.md')
    expect(closeFileTab).not.toHaveBeenCalled()
  })

  it('has Close and Pin and no Unpin on a tab that is not pinned', () => {
    expect(labels(['/a/other.md'])).toEqual(['Close', 'Pin', 'Close others', 'Close all', 'Copy path', 'Reveal'])
  })

  it('Pin then Unpin from the menu round-trips', () => {
    pins.length = 0
    const run = (label: string) => tabMenuItems('/a/one.md', pins).find((i) => i.label === label)!.run()
    run('Pin')
    expect(pins).toEqual(['/a/one.md'])
    expect(labels(pins)).toContain('Unpin')
    run('Unpin')
    expect(pins).toEqual([])
    expect(labels(pins)).toContain('Pin')
    expect(closeFileTab).not.toHaveBeenCalled()
  })
})

describe('tab strip', () => {
  it('draws no X on a pinned tab, an X on the others, and dims a missing pinned file', () => {
    vi.mocked(useApp).mockReturnValue({
      tabs: { tabs: [{ path: '/a/pin.md', permanent: true }, { path: '/a/open.md', permanent: true }], active: '/a/open.md', recent: [] },
      pinned: ['/a/pin.md'], dirtyNotes: [], tabNotice: null, editPath: null, missingFiles: ['/a/pin.md'],
    } as unknown as ReturnType<typeof useApp>)
    const html = renderToStaticMarkup(<ViewerTabs />)
    const tab = (path: string) => html.slice(html.indexOf(`data-path="${path}"`)).split('data-path=')[1]
    expect(tab('/a/pin.md')).not.toContain('doc-close')
    expect(tab('/a/pin.md')).toContain('Pinned')
    expect(html).toMatch(/class="doc-tab missing" data-path="\/a\/pin.md"|data-path="\/a\/pin.md" class="doc-tab missing"/)
    expect(tab('/a/open.md')).toContain('doc-close')
  })
})
