import { Menu, MenuItem } from '@tauri-apps/api/menu'
import { isTextEntry } from './keys'
import { closeFileTab, getApp } from './store'

let lastClose = 0

/** Closes the active tab. Does nothing while a text field has focus, so Cmd-W never takes keys from typing. */
export function closeActiveTab() {
  const now = Date.now()
  if (now - lastClose < 150 || isTextEntry(document.activeElement)) return
  const active = getApp().tabs.active
  if (!active) return
  lastClose = now
  closeFileTab(active)
}

/**
 * macOS binds Cmd-W to the menu's Close Window, which closes the app window before the page sees the key.
 * This swaps that menu item for one that closes the active tab. Outside Tauri it does nothing.
 */
export async function bindCloseTabToMenu(): Promise<void> {
  try {
    const menu = await Menu.default()
    for (const top of await menu.items()) {
      if (!('items' in top)) continue
      const items = await top.items()
      for (let i = 0; i < items.length; i++) {
        if ((await items[i].text()) !== 'Close Window') continue
        await top.remove(items[i])
        await top.insert(await MenuItem.new({ id: 'close-tab', text: 'Close Tab', accelerator: 'CmdOrCtrl+W', action: closeActiveTab }), i)
        await menu.setAsAppMenu()
        return
      }
    }
  } catch {
    // No native menu to change (a browser, or the screenshot harness).
  }
}
