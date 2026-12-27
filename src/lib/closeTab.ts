import { Menu, MenuItem } from '@tauri-apps/api/menu'
import { isTextEntry, isWebContent } from './keys'
import { reopenTabCommand } from './reopenTab'
import { closeFileTab, getApp } from './store'

let lastClose = 0

/** Closes the active tab. Does nothing while a text field or a web pane has focus, so Cmd-W never takes keys from
 *  typing or closes a file tab while a page is in use. */
export function closeActiveTab() {
  const now = Date.now()
  if (now - lastClose < 150 || isTextEntry(document.activeElement) || isWebContent(document.activeElement)) return
  const active = getApp().tabs.active
  if (!active) return
  lastClose = now
  closeFileTab(active)
}

export interface MenuReplacement {
  id: string
  text: string
  accelerator: string
  action: () => void
}

/**
 * macOS binds Cmd-W to the menu's Close Window, which closes the app window before the page sees the key.
 * This swaps that menu item for one that closes the active tab, puts Reopen Closed Tab under the first of them, and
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
