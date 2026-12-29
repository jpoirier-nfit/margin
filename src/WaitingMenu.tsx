import { getDock, showPreview } from './lib/dock'
import type { MenuEntry } from './lib/menuNav'
import { PREVIEW_PANE } from './lib/panes'
import { baseName } from './lib/pins'
import { restoreTab, useApp } from './lib/store'
import { useWaiting, type Waiting } from './lib/waiting'
import { DropMenu } from './ViewMenus'

const timeText = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** The owner chose a waiting file: its tab comes to the front, and so does the preview. */
function show(path: string) {
  restoreTab(path)
  showPreview(false)
  getDock()?.getPanel(PREVIEW_PANE)?.api.setActive()
}

export const waitingMenu = (files: readonly Waiting[]): MenuEntry[] =>
  files.map(({ path, at }) => ({ kind: 'item', id: path, label: baseName(path), tag: timeText(at), title: path, onSelect: () => show(path) }))

/** The toolbar's "N waiting": files the AI opened in the background and the owner has not looked at. Absent at zero. */
export function WaitingMenu() {
  const files = useWaiting(useApp().root)
  if (files.length === 0) return null
  return (
    <DropMenu
      label={`${files.length} waiting`}
      ariaLabel={`${files.length} waiting, opened in the background`}
      title="Files the AI opened while you were editing"
      entries={waitingMenu(files)}
    />
  )
}
