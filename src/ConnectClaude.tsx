import { useEffect, useRef, useState } from 'react'
import { bridgeConnectCommand, bridgeStatus, copyAgentPrompt, copyText } from './lib/bridge'
import { bridgeMovedNotice, type BridgeStatus } from './lib/bridgeNotice'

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

/** Copies the `claude mcp add` command to the clipboard. The token is never rendered. */
export function ConnectClaude() {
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

  return (
    <>
      <button
        onClick={() => void connect()}
        title="After you paste the copied command in a terminal, Claude Code can see what you have open here, read any text file in the open folder (including files such as .env), and open a file for you. It cannot change anything."
      >
        Connect AI agent
      </button>
      {note && <span className="dim">{note}</span>}
    </>
  )
}

/** What the "For AI agents" section in Settings says above its Copy button. */
export const AGENT_PROMPT_HELP =
  'Copies a prompt for an AI agent: how to use Margin as its display (show files and diffs here instead of in the chat, read what you have selected) and its limits. It holds no token and no path; the agent still needs Connect AI agent.'

/** What the "For AI agents" section says under the agent prompt: an agent's own page in a web pane. */
export const WEB_PANE_AGENT_HELP =
  'An agent can also build a small page for you, served on 127.0.0.1 (for example python3 -m http.server 8080 --bind 127.0.0.1 in a folder it made). Add its address once under Web panes to open it beside your files.'

/** The Settings section with the copyable agent prompt. The prompt comes from the backend and is never rendered. */
export function AgentPromptSection() {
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

  return (
    <section>
      <div className="settings-title">For AI agents</div>
      <div className="dim settings-help settings-note">{AGENT_PROMPT_HELP}</div>
      <button className="settings-link" onClick={() => void copy()}>Copy agent prompt</button>
      {note && <span className="dim settings-help">{note}</span>}
      <div className="dim settings-help settings-note">{WEB_PANE_AGENT_HELP}</div>
    </section>
  )
}
