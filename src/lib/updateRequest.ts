/**
 * The AI's `margin_check_for_updates` request, passed from the bridge to the toolbar's Check for update. The toolbar
 * runs the same check its button runs and shows the same dialog; installing stays the owner's click in that dialog.
 */

type Listener = () => void
const listeners = new Set<Listener>()

/** Asks the toolbar to check for an update, as if the owner clicked Check for update. Nothing listens in dev mode. */
export function requestUpdateCheck(): void {
  for (const l of [...listeners]) l()
}

/** Calls `l` on each request; returns the unsubscribe. */
export function onUpdateCheckRequest(l: Listener): () => void {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** What the toolbar says when the AI asks a copy that follows a local checkout: its check builds and installs `main`
 *  without a dialog, so only the owner may start it. */
export const LOCAL_CHECK_REFUSED =
  'The AI asked to check for updates. This copy follows a local checkout, where Check for update builds and installs main, so only you can start it.'
