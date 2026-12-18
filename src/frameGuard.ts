/**
 * Margin runs only as the window's own page. A web pane's page can put `tauri://localhost` in a frame of its own;
 * WebKit does not stop that (`frame-ancestors` is not applied to Tauri's custom scheme), and such a frame shares the
 * app's origin and storage. Imported first by `main.tsx`, so in a frame nothing else of the app runs.
 */
export const isFramed = (w: { self: unknown; top: unknown }) => w.self !== w.top

export function refuseToRunInAFrame(w: { self: unknown; top: unknown } | undefined, clear: () => void) {
  if (w === undefined || !isFramed(w)) return
  clear()
  throw new Error('Margin does not run inside a frame.')
}

refuseToRunInAFrame(typeof window === 'undefined' ? undefined : window, () => document.documentElement.replaceChildren())
