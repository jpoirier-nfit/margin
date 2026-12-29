import { Menu, MenuItem } from '@tauri-apps/api/menu'
import type { IDockviewPanel } from 'dockview-react'
import { getDock } from './dock'
import { isTextEntry, isWebContent } from './keys'
import { isCloseablePane, isSplitPane, isWebPane, PREVIEW_PANE } from './panes'
import { closeSplitByOwner, reopenTabCommand } from './reopenTab'
import { getSettings } from './settingsStore'
import { closeFileTab, getApp } from './store'
import { closeWebPane, confirmCloseLocked } from './webPanes'

let lastClose = 0

/** Closes what has focus: the shown file tab in the preview, else the active pane as its tab's x does. A pane without
 *  an x (Files, Recent edits, Git, Changes) stays, and so does the preview's tab. Does nothing while a text field or a
 *  web pane's page has focus, so Cmd-W never takes keys from typing or from a page in use. */
export function closeActiveTab() {
  const now = Date.now()
  if (now - lastClose < 150 || isTextEntry(document.activeElement) || isWebContent(document.activeElement)) return
  const panel = getDock()?.activePanel
  if (!canClosePane(panel?.id)) return
  lastClose = now
  closePane(panel)
}

/** Whether `closePane` has something to close in the pane `id` (none: the preview). */
export const canClosePane = (id: string = PREVIEW_PANE) => (id === PREVIEW_PANE ? getApp().tabs.active !== null : isCloseablePane(id))

/** What Cmd-W does to `panel`, wherever the focus is: the shown file tab for the preview (or no panel), else the pane. */
export function closePane(panel: IDockviewPanel | undefined) {
  if (panel && panel.id !== PREVIEW_PANE) {
    if (isSplitPane(panel.id)) closeSplitByOwner(panel.params, () => panel.api.close())
    else if (isWebPane(panel.id)) void closeWebPane(panel, getSettings().webBookmarks, confirmCloseLocked)
    else panel.api.close()
    return
  }
  const active = getApp().tabs.active
  if (active) void closeFileTab(active)
}

export interface MenuReplacement {
  id: string
  text: string
  accelerator: string
  action: () => void
}

/**
 * macOS binds Cmd-W to the menu's Close Window, which closes the app window before the page sees the key.
 * This swaps that menu item for one that closes the focused tab or pane, puts Reopen Closed Tab under the first of them, and
 * swaps any item named in `extra` (by its current text) for the replacement given. Outside Tauri it does nothing.
 */
export async function bindCloseTabToMenu(extra: Record<string, MenuReplacement> = {}): Promise<void> {
  const swaps: Record<string, MenuReplacement> = {
    'Close Window': { id: 'close-tab', text: 'Close Tab', accelerator: 'CmdOrCtrl+W', action: closeActiveTab },
    ...extra,
  }
  const reopen: MenuReplacement = { id: 'reopen-tab', text: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', action: reopenTabCommand }
  let reopenPlaced = false
  try {
    const menu = await Menu.default()
    for (const top of await menu.items()) {
      if (!('items' in top)) continue
      const items = await top.items()
      let closeAt = -1
      for (let i = 0; i < items.length; i++) {
        const swap = swaps[await items[i].text()]
        if (!swap) continue
        await top.remove(items[i])
        await top.insert(await MenuItem.new(swap), i)
        if (swap.id === 'close-tab') closeAt = i
      }
      if (closeAt < 0 || reopenPlaced) continue
      await top.insert(await MenuItem.new(reopen), closeAt + 1)
      reopenPlaced = true
    }
    await menu.setAsAppMenu()
  } catch {
    // No native menu to change (a browser, or the screenshot harness).
  }
}
