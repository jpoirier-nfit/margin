import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Settings opens from a `useState(false)`: rendering it open means starting that state at true. Outside a render
// (calling a component as a function) the hooks have no dispatcher, so they hand back their initial value.
let rendering = false
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => {
    if (!rendering) return [init, () => {}]
    return init === false ? [true, () => {}] : react.useState(init)
  }) as typeof react.useState
  const useSyncExternalStore = ((sub, get, server) => react.useSyncExternalStore(sub, get, server ?? get)) as typeof react.useSyncExternalStore
  const hooks = { useState, useSyncExternalStore }
  return { ...react, ...hooks, default: { ...react, ...hooks } }
})
const PROMPT = 'You can use Margin. Start with margin_get_state.'
const CONNECT = 'claude mcp add margin --header "Authorization: Bearer secret"'
const invoke = vi.fn(async (cmd: string) => (cmd === 'bridge_agent_prompt' ? PROMPT : cmd === 'bridge_connect_command' ? CONNECT : null))
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }))
vi.mock('./lib/api', () => ({ api: {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
const written: string[] = []
vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => void written.push(t) } })

const { AGENT_PROMPT_HELP, AgentPromptSection } = await import('./ConnectClaude')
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
  invoke.mockClear()
})

describe('For AI agents in Settings', () => {
  it('shows a short explanation and a Copy agent prompt button, never the prompt itself', () => {
    const html = render(<SettingsMenu onShowHidden={() => {}} />)
    expect(html).toContain('For AI agents')
    expect(html).toContain('Copy agent prompt')
    expect(html).toContain(AGENT_PROMPT_HELP.replace(/'/g, '&#x27;'))
    expect(html).not.toContain(PROMPT)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('the explanation says what the prompt is for and holds no path or token', () => {
    expect(AGENT_PROMPT_HELP).toMatch(/display/)
    expect(AGENT_PROMPT_HELP).toMatch(/Connect Claude/)
    expect(AGENT_PROMPT_HELP).not.toMatch(/[/~\\]/)
    expect(AGENT_PROMPT_HELP.length).toBeLessThan(300)
  })

  it('the button copies the backend agent prompt, never the connect command', async () => {
    const button = findByText(AgentPromptSection(), 'Copy agent prompt')
    expect(button).not.toBeNull()
    button!.props.onClick!()
    await vi.waitFor(() => expect(written).toEqual([PROMPT]))
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['bridge_agent_prompt'])
  })

  it('copyAgentPrompt writes exactly what bridge_agent_prompt returns', async () => {
    await copyAgentPrompt()
    expect(written).toEqual([PROMPT])
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['bridge_agent_prompt'])
  })
})
