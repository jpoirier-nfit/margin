/** What `bridge_status` returns. `moves` counts port moves in this run. */
export interface BridgeStatus {
  port: number | null
  movedFrom: number | null
  moves: number
}

/** The warning to show after the bridge moved port, or null when there is none or it was dismissed. */
export function bridgeMovedNotice(status: BridgeStatus | null, dismissedMoves: number): string | null {
  if (!status || status.port === null || status.movedFrom === null || status.moves <= dismissedMoves) return null
  return (
    `The Claude bridge moved from port ${status.movedFrom} to port ${status.port}. ` +
    'The old Claude Code connection no longer works: click Connect AI agent and paste the command again.'
  )
}
