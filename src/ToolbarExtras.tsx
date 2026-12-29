import { useEffect } from 'react'
import { closeActiveTab } from './lib/closeTab'
import { canBack, canForward } from './lib/history'
import { bindLabel } from './lib/keys'
import { nthPin } from './lib/pins'
import { reopenTabCommand } from './lib/reopenTab'
import { matchAll, type Match } from './lib/settingsSearch'
import { useSettings } from './lib/settingsStore'
import { getApp, navigateHistory, openFile, useApp } from './lib/store'
import { nextSetting, setThemeSetting, useThemeSetting } from './lib/theme'

/** Cmd-1..9 jump to the nth pinned file; Cmd-[ and Cmd-] walk the history; Cmd-W closes the focused tab or pane and Cmd-Shift-T
 *  reopens the last closed one. */
export function onGlobalKey(e: KeyboardEvent) {
  if (!e.metaKey || e.ctrlKey || e.altKey) return
  if (e.shiftKey) {
    if (e.key.toLowerCase() !== 't') return
    e.preventDefault()
    reopenTabCommand()
  } else if (e.key === '[' || e.key === ']') {
    e.preventDefault()
    navigateHistory(e.key === '[' ? -1 : 1)
  } else if (e.key === 'w') {
    e.preventDefault()
    closeActiveTab()
  } else if (/^[1-9]$/.test(e.key)) {
    const path = nthPin(getApp().pinned, Number(e.key))
    if (path) {
      e.preventDefault()
      openFile(path, true)
    }
  }
}

export function useGlobalShortcuts() {
  useEffect(() => {
    window.addEventListener('keydown', onGlobalKey)
    return () => window.removeEventListener('keydown', onGlobalKey)
  }, [])
}

export function HistoryButtons() {
  const { history } = useApp()
  return (
    <>
      <button title="Back (Cmd-[)" disabled={!canBack(history)} onClick={() => navigateHistory(-1)}>&lt;</button>
      <button title="Forward (Cmd-])" disabled={!canForward(history)} onClick={() => navigateHistory(1)}>&gt;</button>
    </>
  )
}

export function ThemeToggle() {
  const setting = useThemeSetting()
  return (
    <button className="settings-link" title="Theme: dark, light or follow the system" onClick={() => setThemeSetting(nextSetting(setting))}>
      Theme: {setting}
    </button>
  )
}

const SHORTCUTS: [string, string][] = [
  ['Esc', 'Close quick look, a context menu, or the new name field'],
  ['Cmd-1 to Cmd-9', 'Jump to the nth pinned file'],
  ['Cmd-W', 'Close what has focus: the file tab in the preview, or a split, web or extra Files pane (not while typing in a field)'],
  ['Cmd-Shift-T', 'Reopen the last closed file tab or split pane; again for the one before (not while typing in a field)'],
  ['Cmd-T', 'New Files view of the current root, beside it (not while typing in a field)'],
  ['Cmd-O', 'Open a folder as a new Files view beside the current one (not while typing in a field)'],
  ['Cmd-[', 'Back to the previous file, folder or root'],
  ['Cmd-]', 'Forward to the next file, folder or root'],
  ['Cmd-Up', 'Root the focused files pane at the folder above'],
  ['Cmd-F', 'Preview (after a click in it): find in this file; Enter and Shift-Enter step, Esc closes'],
  ['Cmd-+, Cmd--, Cmd-0', 'Preview (after a click in it): larger, smaller, default text size; or zoom in, out, 100% on images and video'],
  ['Cmd-scroll, pinch', 'Preview: text size for text, zoom for images and video'],
  ['Scroll, Shift-scroll, drag', 'Images and video: zoom at the pointer, pan; drag pans a zoomed one (a video above its controls)'],
  ['Cmd-S', 'Save the note being edited'],
  ['Enter', 'Create the new note or folder named in the tree'],
  ['Click, Cmd-click, Shift-click', 'Select files in the tree; Cmd-A selects every row of the pane'],
  ['F2 or Enter', 'Rename the selected item (Esc cancels)'],
  ['Cmd-X, Cmd-C, Cmd-V', 'Cut, copy and paste files in the tree'],
  ['Option-drag', 'Copy instead of move when dropping on a folder'],
  ['Delete, Cmd-Backspace', 'Move the selection to the Trash'],
  ['Cmd-Z, Cmd-Shift-Z', 'Undo and redo file operations (outside text fields)'],
  ['In a web pane', 'Keys go to the page; Cmd-W and Undo leave Margin alone. How to write one: Settings, Web panes'],
]

/** The Shortcuts section in Settings, folded until asked for or searched. */
export function ShortcutsSection({ match = matchAll }: { match?: Match }) {
  const { keybinds } = useSettings()
  const all: [string, string][] = [
    [bindLabel(keybinds.clearMarks), 'Mark the changes shown in the selected file as seen (outside text fields)'],
    [bindLabel(keybinds.quickLook), 'Quick look at the selected file (outside text fields)'],
    ...SHORTCUTS,
  ]
  const shown = all.filter(([keys, what]) => match(`Shortcuts keyboard ${keys} ${what}`))
  if (shown.length === 0) return null
  return (
    <section>
      <div className="settings-title">Shortcuts</div>
      <details className="shortcuts-fold" open={match !== matchAll}>
        <summary>{match === matchAll ? 'Show all shortcuts' : 'Matching shortcuts'}</summary>
        <ul className="shortcuts-list">
          {shown.map(([keys, what]) => (
            <li key={keys}><kbd>{keys}</kbd><span>{what}</span></li>
          ))}
        </ul>
      </details>
    </section>
  )
}
