import { useEffect, useRef, useState } from 'react'
import { bridgeConnectCommand, bridgeStatus, copyAgentPrompt, copyText } from './lib/bridge'
import { bridgeMovedNotice, type BridgeStatus } from './lib/bridgeNotice'
import type { SettingRow } from './SettingRows'

/** A warning that stays until dismissed when the bridge had to move port and replace its token. */
export function BridgeMovedBanner() {
  const [status, setStatus] = useState<BridgeStatus | null>(null)
  const [dismissed, setDismissed] = useState(0)

  useEffect(() => {
    bridgeStatus().then(setStatus, () => setStatus(null))
  }, [])

  const text = bridgeMovedNotice(status, dismissed)
  if (!text || !status) return null
  return (
    <div className="error notice">
      <span>{text}</span>
      <button onClick={() => setDismissed(status.moves)}>Dismiss</button>
    </div>
  )
}

/** What connecting allows, on every Connect AI agent button. */
export const CONNECT_TITLE =
  'After you paste the copied command in a terminal, Claude Code can see what you have open here, read any text file in the open folder (including files such as .env), and open a file for you. It cannot change anything.'

/** Copies the `claude mcp add` command to the clipboard; `note` says how that went. The token is never rendered. */
export function useConnectAgent() {
  const [note, setNote] = useState<string | null>(null)

  const connect = async () => {
    try {
      await copyText(await bridgeConnectCommand())
      setNote('Copied. Paste it in a terminal.')
    } catch {
      setNote('Claude bridge is not running.')
    }
    setTimeout(() => setNote(null), 6000)
  }

  return { note, connect }
}

/** What Settings says about the agent prompt. */
export const AGENT_PROMPT_HELP =
  'Tells an AI agent how to use Margin as its display, and its limits. It holds no token and no path; the agent still needs Connect AI agent.'

/** What "How to write a web pane" in Settings says about an agent's own page. */
export const WEB_PANE_AGENT_HELP =
  'An agent can also build a small page for you, served on 127.0.0.1 (for example python3 -m http.server 8080 --bind 127.0.0.1 in a folder it made). Add its address once under Web panes to open it beside your files.'

/** The Settings row that copies the agent prompt. The prompt comes from the backend and is never rendered. */
export function useAgentPromptRow(): SettingRow {
  const [note, setNote] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const copy = async () => {
    if (timer.current) clearTimeout(timer.current)
    try {
      await copyAgentPrompt()
      setNote('Copied. Paste it to your agent.')
    } catch {
      setNote('Could not copy the prompt.')
    }
    timer.current = setTimeout(() => setNote(null), 6000)
  }

  return {
    id: 'agentprompt',
    name: 'Copy agent prompt',
    help: AGENT_PROMPT_HELP,
    words: 'Claude MCP',
    note,
    run: () => void copy(),
    control: <button onClick={() => void copy()}>Copy</button>,
  }
}
