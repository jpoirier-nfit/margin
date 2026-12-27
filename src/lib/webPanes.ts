/** What a web pane shows and how it closes: logic over its saved params and the bookmarks. Its only I/O is the question
 *  `confirmCloseLocked` asks. */

import { ask } from '@tauri-apps/plugin-dialog'
import { isWebPane } from './panes'
import type { WebBookmark } from './webBookmarks'
import { checkWebUrl } from './webUrl'

/** Margin's own origin: a pane never frames the app (in dev mode the app is itself an http://localhost page). */
export const appOrigin = (): string | undefined => (typeof location === 'undefined' ? undefined : location.origin)

export type WebPaneTarget =
  | { ok: true; bookmark: WebBookmark; url: string }
  | { ok: false; title: string; detail: string }

/**
 * The page a web pane loads. A pane names its bookmark by id; the address comes from that bookmark as Settings has it
 * now and is checked again here, so a saved layout can never make a pane load an address `checkWebUrl` refuses.
 */
export function resolveWebPane(params: unknown, bookmarks: readonly WebBookmark[], origin: string | undefined): WebPaneTarget {
  const id = typeof params === 'object' && params !== null ? (params as { bookmark?: unknown }).bookmark : undefined
  const bookmark = typeof id === 'string' ? bookmarks.find((b) => b.id === id) : undefined
  if (!bookmark)
    return {
      ok: false,
      title: 'This bookmark was removed',
      detail: 'The pane was opened from a web pane bookmark that is no longer in Settings. Close the pane, or add the bookmark again.',
    }
  const check = checkWebUrl(bookmark.url, origin)
  if (!check.ok) return { ok: false, title: 'This address is not allowed', detail: `${bookmark.url}: ${check.reason}` }
  return { ok: true, bookmark, url: check.url }
}

/** The bookmark of a locked web pane, or null when the pane is not locked (or its bookmark is gone). */
export function lockedBookmark(params: unknown, bookmarks: readonly WebBookmark[]): WebBookmark | null {
  const t = resolveWebPane(params, bookmarks, undefined)
  return t.ok && t.bookmark.locked ? t.bookmark : null
}

interface PanelLike {
  id: string
  params?: unknown
}

/** The open web pane showing `url`, if any. */
export const webPaneShowing = <P extends PanelLike>(panels: readonly P[], bookmarks: readonly WebBookmark[], url: string): P | undefined =>
  panels.find((p) => {
    if (!isWebPane(p.id)) return false
    const t = resolveWebPane(p.params, bookmarks, undefined)
    return t.ok && t.url === url
  })

/** Asks before the tab's x or Cmd-W closes a locked web pane. True means close. */
export const confirmCloseLocked = (name: string): Promise<boolean> =>
  ask(`"${name}" is a locked web pane. Close it anyway?`, { title: 'Locked web pane', kind: 'warning', okLabel: 'Close', cancelLabel: 'Keep open' })

/** Closes a web pane from its tab. A locked one closes only after `confirm` says yes. True when it closed. */
export async function closeWebPane(
  panel: PanelLike & { api: { close: () => void } },
  bookmarks: readonly WebBookmark[],
  confirm: (name: string) => Promise<boolean>,
): Promise<boolean> {
  const locked = lockedBookmark(panel.params, bookmarks)
  if (locked && !(await confirm(locked.name))) return false
  panel.api.close()
  return true
}

/**
 * The web pane that shows a refused navigation. The guard cannot say which frame tried it, so the notice goes to the
 * web pane in front when it is the active pane, else to the only web pane on screen, else to none.
 */
export function blockedNoticePane(panes: readonly { id: string; visible: boolean }[], activeId: string | undefined): string | null {
  const shown = panes.filter((p) => isWebPane(p.id) && p.visible)
  if (activeId !== undefined && shown.some((p) => p.id === activeId)) return activeId
  return shown.length === 1 ? shown[0].id : null
}

/** The notice for an `openWebPane` result that opened nothing. */
export function openWebPaneNotice(result: string, cap: number): string | null {
  if (result === 'off') return 'Web panes are turned off in Settings.'
  if (result === 'full') return `Margin shows at most ${cap} web panes. Close one to open another.`
  if (result === 'refused') return "This bookmark's address is not allowed in a web pane."
  if (result === 'unknown') return 'That bookmark no longer exists.'
  return null
}

/**
 * A web pane's page, step by step. A hidden pane (its tab not in front) has no frame at all, so nothing in it runs;
 * shown, it checks that the server answers (`checking`), then loads the frame (`loading`, `ready`) or offers Retry
 * (`down`). `attempt` numbers each check, so the answer to an older one is ignored, and keys the frame, so Reload
 * makes a new one.
 */
export type WebPaneView = { phase: 'hidden' | 'checking' | 'down' | 'loading' | 'ready'; attempt: number }

export type WebPaneEvent =
  | { type: 'show' }
  | { type: 'hide' }
  | { type: 'reload' }
  | { type: 'probed'; attempt: number; up: boolean }
  | { type: 'loaded'; attempt: number }

export const initialWebPaneView = (visible: boolean): WebPaneView => ({ phase: visible ? 'checking' : 'hidden', attempt: visible ? 1 : 0 })

export function webPaneStep(v: WebPaneView, e: WebPaneEvent): WebPaneView {
  switch (e.type) {
    case 'show':
      return v.phase === 'hidden' ? { phase: 'checking', attempt: v.attempt + 1 } : v
    case 'hide':
      return { phase: 'hidden', attempt: v.attempt }
    case 'reload':
      return v.phase === 'hidden' ? v : { phase: 'checking', attempt: v.attempt + 1 }
    case 'probed':
      return v.phase === 'checking' && e.attempt === v.attempt ? { phase: e.up ? 'loading' : 'down', attempt: v.attempt } : v
    case 'loaded':
      return v.phase === 'loading' && e.attempt === v.attempt ? { phase: 'ready', attempt: v.attempt } : v
  }
}
