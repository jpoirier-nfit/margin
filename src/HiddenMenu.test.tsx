import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultHidden, type HiddenSettings } from './lib/hidden'

const store = vi.hoisted(() => ({ current: null as unknown as HiddenSettings, setHidden: vi.fn() }))
vi.mock('./lib/hiddenStore', () => ({ useHidden: () => store.current, setHidden: store.setHidden }))

const { HiddenMenu, TreeHiddenSwitch } = await import('./HiddenMenu')

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>

/** Every element in a tree of React elements, without rendering components. */
function elements(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement(node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}

beforeEach(() => {
  store.current = defaultHidden()
  store.setHidden.mockReset()
})

describe('TreeHiddenSwitch', () => {
  it.each([[false, true], [true, false]])('switched from %s reports %s', (on, checked) => {
    const onChange = vi.fn()
    const input = elements(TreeHiddenSwitch({ on, onChange })).find((e) => e.type === 'input')!
    ;(input.props.onChange as (e: unknown) => void)({ target: { checked } })
    expect(onChange).toHaveBeenCalledWith(checked)
  })

  it('is unchecked and says hidden files are left out when off, checked and dimmed when on', () => {
    const offHtml = renderToStaticMarkup(<TreeHiddenSwitch on={false} onChange={() => {}} />)
    expect(offHtml).not.toContain('checked')
    expect(offHtml).toContain('Show hidden files in the tree')
    expect(offHtml).toContain('left out of the tree; a folder holding only hidden files looks empty')
    const onHtml = renderToStaticMarkup(<TreeHiddenSwitch on onChange={() => {}} />)
    expect(onHtml).toContain('checked')
    expect(onHtml).toContain('show in the tree, dimmed')
  })
})

describe('HiddenMenu', () => {
  const treeSwitch = () => elements(HiddenMenu()).find((e) => e.type === TreeHiddenSwitch)!

  it('shows the stored switch state', () => {
    expect(treeSwitch().props.on).toBe(false)
    store.current = { ...defaultHidden(), showInTree: true }
    expect(treeSwitch().props.on).toBe(true)
  })

  it.each([true, false])('turning the switch to %s saves it and keeps the other settings', (on) => {
    store.current = { ...defaultHidden(), custom: '*.orig', showInTree: !on }
    ;(treeSwitch().props.onChange as (on: boolean) => void)(on)
    expect(store.setHidden).toHaveBeenCalledWith({ ...defaultHidden(), custom: '*.orig', showInTree: on })
  })

  it('leaves what the tree shows to the switch in its help text', () => {
    expect(renderToStaticMarkup(<HiddenMenu />)).not.toContain('stay in the tree')
  })
})
