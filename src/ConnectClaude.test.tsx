import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Settings opens from a `useState(false)`: rendering it open means starting that state at true. Outside a render
// (calling a component as a function) the hooks have no dispatcher, so they hand back their initial value.
// Outside a render the setter records what the component shows, and effects are kept so a test can unmount.
let rendering = false
const shown: (string | null)[] = []
const effects: (() => void | (() => void))[] = []
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => {
    if (!rendering) return [init, (v: string | null) => void shown.push(v)]
    return init === false ? [true, () => {}] : react.useState(init)
  }) as typeof react.useState
  const useRef = ((init?: unknown) => (rendering ? react.useRef(init) : { current: init })) as typeof react.useRef
  const useEffect = ((fn: () => void | (() => void), deps?: unknown[]) =>
    rendering ? react.useEffect(fn, deps) : void effects.push(fn)) as typeof react.useEffect
  const useSyncExternalStore = ((sub, get, server) => react.useSyncExternalStore(sub, get, server ?? get)) as typeof react.useSyncExternalStore
  const hooks = { useState, useRef, useEffect, useSyncExternalStore }
  return { ...react, ...hooks, default: { ...react, ...hooks } }
})
const PROMPT = 'You can use Margin. Start with margin_get_state.'
const CONNECT = 'claude mcp add margin --header "Authorization: Bearer secret"'
const invoke = vi.fn(async (cmd: string) => (cmd === 'bridge_agent_prompt' ? PROMPT : cmd === 'bridge_connect_command' ? CONNECT : null))
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }))
vi.mock('./lib/api', () => ({ api: {} }))
vi.mock('./lib/theme', () => ({ useThemeSetting: () => 'dark', nextSetting: () => 'light', setThemeSetting: () => {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
const written: string[] = []
let clipboardWorks = true
let execCommandWorks = true
vi.stubGlobal('navigator', {
  clipboard: {
    writeText: async (t: string) => {
      if (!clipboardWorks) throw new Error('refused')
      written.push(t)
    },
  },
})
const fallback = { style: {}, value: '', select: () => {}, remove: () => {} }
vi.stubGlobal('document', {
  createElement: () => fallback,
  body: { appendChild: () => {} },
  execCommand: () => {
    if (execCommandWorks) written.push(fallback.value)
    return execCommandWorks
  },
})

const { AGENT_PROMPT_HELP, WEB_PANE_AGENT_HELP, AgentPromptSection } = await import('./ConnectClaude')
const { SettingsMenu } = await import('./SettingsMenu')
const { copyAgentPrompt } = await import('./lib/bridge')

const render = (el: ReactElement) => {
  rendering = true
  try {
    return renderToStaticMarkup(el)
  } finally {
    rendering = false
  }
}

/** The first element in `node` whose children's text includes `label`. */
function findByText(node: ReactNode, label: string): ReactElement<{ onClick?: () => void; children?: ReactNode }> | null {
  if (!isValidElement(node)) return Array.isArray(node) ? node.map((n) => findByText(n, label)).find(Boolean) ?? null : null
  const el = node as ReactElement<{ children?: ReactNode }>
  if (el.props.children === label) return el
  return findByText(el.props.children, label)
}

beforeEach(() => {
  written.length = 0
  shown.length = 0
  effects.length = 0
  clipboardWorks = true
  execCommandWorks = true
  invoke.mockClear()
  vi.useRealTimers()
})

const clickCopy = () => findByText(AgentPromptSection(), 'Copy agent prompt')!.props.onClick!

describe('For AI agents in Settings', () => {
  it('shows a short explanation and a Copy agent prompt button, never the prompt itself', () => {
    const html = render(<SettingsMenu onShowHidden={() => {}} updates={{ status: null, release: { kind: 'idle' } } as never} />)
    expect(html).toContain('For AI agents')
    expect(html).toContain('Copy agent prompt')
    expect(html).toContain(AGENT_PROMPT_HELP.replace(/'/g, '&#x27;'))
    expect(html).not.toContain(PROMPT)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('has the switch that lets the AI see the panels, on by default and off once turned off', async () => {
    const { setAiPanels } = await import('./lib/settingsStore')
    const box = () => /<input type="checkbox"([^>]*)\/><span>Let the AI see my panels/.exec(render(<SettingsMenu onShowHidden={() => {}} updates={{ status: null, release: { kind: 'idle' } } as never} />))?.[1]
    expect(box()).toContain('checked')
    setAiPanels(false)
    expect(box()).toBe('')
    setAiPanels(true)
  })

  it('the explanation says what the prompt is for and holds no path or token', () => {
    expect(AGENT_PROMPT_HELP).toMatch(/display/)
    expect(AGENT_PROMPT_HELP).toMatch(/Connect AI agent/)
    expect(AGENT_PROMPT_HELP).not.toMatch(/[/~\\]/)
    expect(AGENT_PROMPT_HELP.length).toBeLessThan(300)
  })

  it('says under the prompt how an agent can serve a page for a web pane, with no path or token', () => {
    const html = render(<SettingsMenu onShowHidden={() => {}} updates={{ status: null, release: { kind: 'idle' } } as never} />)
    expect(html).toContain(WEB_PANE_AGENT_HELP)
    expect(html.indexOf(WEB_PANE_AGENT_HELP)).toBeGreaterThan(html.indexOf('Copy agent prompt'))
    expect(WEB_PANE_AGENT_HELP).toMatch(/127\.0\.0\.1/)
    expect(WEB_PANE_AGENT_HELP).toMatch(/Web panes/)
    expect(WEB_PANE_AGENT_HELP).not.toMatch(/[/~\\]/)
    expect(WEB_PANE_AGENT_HELP.length).toBeLessThan(300)
  })

  it('the button copies the backend agent prompt, never the connect command', async () => {
    const button = findByText(AgentPromptSection(), 'Copy agent prompt')
    expect(button).not.toBeNull()
    button!.props.onClick!()
    await vi.waitFor(() => expect(written).toEqual([PROMPT]))
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['bridge_agent_prompt'])
  })

  it('says Copied after a copy and clears the note 6 s later', async () => {
    vi.useFakeTimers()
    clickCopy()()
    await vi.waitFor(() => expect(shown).toEqual(['Copied. Paste it to your agent.']))
    vi.advanceTimersByTime(6000)
    expect(shown).toEqual(['Copied. Paste it to your agent.', null])
  })

  it('falls back to a hidden textarea when the clipboard API refuses, and says Copied', async () => {
    clipboardWorks = false
    clickCopy()()
    await vi.waitFor(() => expect(shown).toEqual(['Copied. Paste it to your agent.']))
    expect(written).toEqual([PROMPT])
  })

  it('says Could not copy when the clipboard API and the fallback both fail', async () => {
    clipboardWorks = false
    execCommandWorks = false
    clickCopy()()
    await vi.waitFor(() => expect(shown).toEqual(['Could not copy the prompt.']))
    expect(written).toEqual([])
  })

  it('a second click restarts the 6 s timer instead of stacking a second one', async () => {
    vi.useFakeTimers()
    const copy = clickCopy()
    copy()
    await vi.waitFor(() => expect(shown).toHaveLength(1))
    vi.advanceTimersByTime(3000)
    copy()
    await vi.waitFor(() => expect(shown).toHaveLength(2))
    vi.advanceTimersByTime(3000)
    expect(shown).not.toContain(null)
    vi.advanceTimersByTime(3000)
    expect(shown.filter((n) => n === null)).toHaveLength(1)
  })

  it('unmounting clears the pending timer', async () => {
    vi.useFakeTimers()
    clickCopy()()
    await vi.waitFor(() => expect(shown).toHaveLength(1))
    expect(effects).toHaveLength(1)
    const cleanup = effects[0]()
    expect(typeof cleanup).toBe('function')
    ;(cleanup as () => void)()
    vi.advanceTimersByTime(6000)
    expect(shown).not.toContain(null)
  })

  it('copyAgentPrompt writes exactly what bridge_agent_prompt returns', async () => {
    await copyAgentPrompt()
    expect(written).toEqual([PROMPT])
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['bridge_agent_prompt'])
  })
})
