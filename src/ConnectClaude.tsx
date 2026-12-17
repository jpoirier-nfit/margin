import { useState } from 'react'
import { bridgeConnectCommand, copyText } from './lib/bridge'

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
        Connect Claude
      </button>
      {note && <span className="dim">{note}</span>}
    </>
  )
}
