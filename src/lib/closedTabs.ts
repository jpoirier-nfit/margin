/** What the owner closed this session, oldest first, for Reopen Closed Tab. Not persisted. */
export type ClosedTab = { root: string; path: string } & (
  | { kind: 'tab'; /** Its place among the open tabs. */ index: number }
  | { kind: 'split'; direction: 'right' | 'below' }
)

const MAX_CLOSED = 50
let closed: ClosedTab[] = []

export const rememberClosed = (...tabs: ClosedTab[]) => {
  closed = [...closed, ...tabs].slice(-MAX_CLOSED)
}

/** Takes the most recently closed tab of `root` off the list; null when there is none. */
export function takeClosed(root: string): ClosedTab | null {
  const last = closed.filter((c) => c.root === root).pop() ?? null
  closed = closed.filter((c) => c !== last)
  return last
}

/** Points the closed tabs at where a move or rename put their files. */
export const remapClosed = (at: (path: string) => string) => {
  closed = closed.map((c) => ({ ...c, path: at(c.path) }))
}
