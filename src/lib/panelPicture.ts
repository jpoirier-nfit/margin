import { invoke } from '@tauri-apps/api/core'
import type { DockviewApi } from 'dockview-react'
import { snapshotFrame } from './paneControl'
import type { PaneReply, PaneRequest } from './paneControlStore'
import { MODAL_SELECTOR } from './viewMenus'

/** A `bridge-pane` request for a picture of a pane by its dock id (`margin_pane_snapshot` with `pane`). */
export type PanelRequest = PaneRequest & { pane: string }
export const isPanelRequest = (req: PaneRequest | null | undefined): req is PanelRequest => typeof req?.pane === 'string'

export const PANELS_OFF = 'the owner turned off "Let the AI see my panels" in Settings'
export const DIALOG_OPEN = 'a dialog is open over the panes; try again once the owner closes it'

export interface PanelPage {
  width: number
  height: number
  querySelector(selector: string): unknown
}
const currentPage = (): PanelPage => ({ width: window.innerWidth, height: window.innerHeight, querySelector: (s) => document.querySelector(s) })

/**
 * Where the content of the pane `id` is in the window, for the bridge to cut from Margin's own page. Only reads: it
 * never focuses, scrolls or brings a pane to the front. Refused while the setting is off (`allowed`, read at the time of
 * the request) or a dialog is open, which would be in the picture (Git sign-in, say). A pane behind another tab has no
 * frame.
 */
export function panelReply(id: string, allowed: boolean, dock: DockviewApi | null, page: PanelPage = currentPage()): PaneReply {
  if (!allowed) return { error: PANELS_OFF }
  const panel = dock?.getPanel(id)
  if (!panel) return { error: 'the pane is closed' }
  if (page.querySelector(MODAL_SELECTOR) !== null) return { error: DIALOG_OPEN }
  if (!panel.api.isVisible) return { frame: null }
  const group = panel.group.element
  const box = (group.querySelector('.dv-content-container') ?? group).getBoundingClientRect()
  return { frame: snapshotFrame({ x: box.left, y: box.top, width: box.width, height: box.height }, page, null) }
}

/** Answers a panel request over the bridge. */
export function handlePanelRequest(req: PanelRequest, allowed: boolean, dock: DockviewApi | null, page?: PanelPage): PaneReply {
  const reply = panelReply(req.pane, allowed, dock, page)
  void invoke<boolean>('bridge_pane_reply', { id: req.id, reply }).catch(() => {})
  return reply
}
