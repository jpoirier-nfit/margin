import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Outside a render the hooks have no dispatcher: they hand back their initial value, record what the button shows and
// keep the effects, so a test can click and unmount.
const hooks = vi.hoisted(() => ({ rendering: false, shown: [] as unknown[], effects: [] as (() => unknown)[] }))
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => (hooks.rendering ? react.useState(init) : [init, (v: unknown) => void hooks.shown.push(v)])) as typeof react.useState
  const useRef = ((init?: unknown) => (hooks.rendering ? react.useRef(init) : { current: init })) as typeof react.useRef
  const useEffect = ((fn: () => void, deps?: unknown[]) => (hooks.rendering ? react.useEffect(fn, deps) : void hooks.effects.push(fn))) as typeof react.useEffect
  const all = { ...react, useState, useRef, useEffect }
  return { ...all, default: all }
})
vi.mock('../lib/store', () => ({ getApp: () => ({ root: '/a' }), useApp: () => ({ anchorTo: null }) }))
vi.mock('../lib/api', () => ({ api: {} }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))
const writeText = vi.fn(async (_: string) => undefined)
vi.stubGlobal('navigator', { clipboard: { writeText } })

import { CodeBlock, CopyButton } from './CodeBlock'
import { MarkdownView } from './MarkdownView'

const render = (md: string) => {
  hooks.rendering = true
  try {
    return renderToStaticMarkup(<MarkdownView text={md} path="/a/n.md" root="/a" />)
  } finally {
    hooks.rendering = false
  }
}
/** Clicks the copy button of a block whose rendered text is `text`. */
const click = (text: string) => {
  const block = CodeBlock({ text }) as ReactElement<{ children: ReactElement<{ text: string }>[] }>
  const button = CopyButton(block.props.children[1].props) as ReactElement<{ onClick: () => void }>
  button.props.onClick()
}

beforeEach(() => {
  hooks.shown.length = 0
  hooks.effects.length = 0
  writeText.mockReset()
  writeText.mockImplementation(async () => undefined)
  vi.useFakeTimers()
})

describe('the copy button on a code block', () => {
  it('is on every code block, beside the pre, and not on inline code', () => {
    const html = render('`inline`\n\n```js\nx\n```\n\n    indented\n\n- ```\n  nested\n  ```')
    expect(html.match(/<\/code><\/pre><button type="button" class="copy-code">Copy<\/button><\/div>/g)).toHaveLength(3)
    expect(html).toContain('<p><code>inline</code></p>')
  })

  it('copies the text exactly, without the line end the renderer adds', () => {
    click('  a\t<b> &amp;\n\n"c"  \n')
    expect(writeText.mock.calls).toEqual([['  a\t<b> &amp;\n\n"c"  ']])
    click('ends in a blank line\n\n')
    expect(writeText).toHaveBeenLastCalledWith('ends in a blank line\n')
  })

  it('shows markup in a block as text', () => {
    const html = render('```\n<img src=x onerror=alert(1)><script>alert(1)</script>\n```')
    expect(html).not.toMatch(/<img|<script/)
    expect(html).toContain('&lt;script&gt;')
  })

  it('says Copied, then goes back to Copy', async () => {
    click('x\n')
    await vi.waitFor(() => expect(hooks.shown).toEqual(['Copied']))
    vi.advanceTimersByTime(1500)
    expect(hooks.shown).toEqual(['Copied', null])
  })

  it('says Could not copy when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('refused'))
    click('x\n')
    await vi.waitFor(() => expect(hooks.shown).toEqual(['Could not copy']))
  })

  it('drops its timer when unmounted', async () => {
    click('x\n')
    await vi.waitFor(() => expect(hooks.shown).toEqual(['Copied']))
    ;(hooks.effects[0]() as () => void)()
    vi.advanceTimersByTime(1500)
    expect(hooks.shown).toEqual(['Copied'])
  })
})
