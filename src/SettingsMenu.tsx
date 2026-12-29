import { useEffect, useState } from 'react'
import { AgentPromptSection } from './ConnectClaude'
import { KeybindsSection } from './KeybindsSettings'
import { openGitAuthDialog } from './lib/gitAuth'
import { setAutoSync, setSyncMinutes, useGit } from './lib/gitStore'
import { SYNC_INTERVALS } from './lib/persisted'
import { readyVersion } from './lib/releaseUpdate'
import type { FileOpsSettings } from './lib/settings'
import { setAiPanels, setFileOps, useSettings } from './lib/settingsStore'
import { ShortcutsSection, ThemeToggle } from './ToolbarExtras'
import { UpdateSection, type Updates } from './UpdateBar'
import { WebPaneSettings } from './WebPaneSettings'

const SWITCHES: [keyof FileOpsSettings, string, string][] = [
  ['move', 'Move', 'Drag and drop, cut and paste'],
  ['copy', 'Copy and duplicate', 'Option-drag, copy and paste, Duplicate'],
  ['rename', 'Rename', 'F2 or Enter on a selected item'],
  ['newFolder', 'New folder', 'Undoable new folders'],
  ['trash', 'Move to Trash', 'Delete or Cmd-Backspace; never deletes for good'],
]

/** The toolbar's Settings popup. Git and Display link to the settings they already have elsewhere. A dot on the button
 *  says an update is ready; the Updates section, first in the popup, says which. */
export function SettingsMenu({ onShowHidden, updates }: { onShowHidden: () => void; updates: Updates }) {
  const ready = readyVersion(updates.release)
  const [open, setOpen] = useState(false)
  const { fileOps: f, aiPanels } = useSettings()
  const g = useGit()
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <span className="shortcuts-wrap">
      <button
        className={open ? 'on' : ''}
        aria-label={ready ? `Settings, update ${ready} ready` : undefined}
        title={ready ? `Update ${ready} is ready` : undefined}
        onClick={() => setOpen(!open)}
      >
        Settings
        {ready && <span className="update-dot" aria-hidden="true" />}
      </button>
      {open && (
        <>
          <div className="shortcuts-backdrop" onClick={() => setOpen(false)} />
          <div className="menu-list settings" role="dialog" aria-modal="true" aria-label="Settings">
            <UpdateSection updates={updates} />
            <section>
              <div className="settings-title">Appearance</div>
              <ThemeToggle />
            </section>
            <KeybindsSection />
            <ShortcutsSection />
            <section>
              <div className="settings-title">File operations</div>
              <label className="settings-row master">
                <input type="checkbox" checked={f.master} onChange={(e) => setFileOps({ master: e.target.checked })} />
                <span>
                  File operations
                  <span className="dim settings-help">Manage files from the Files tree. Off: the tree is read-only.</span>
                </span>
              </label>
              <div className={`settings-group${f.master ? '' : ' off'}`}>
                {SWITCHES.map(([key, label, help]) => (
                  <label key={key} className="settings-row">
                    <input type="checkbox" disabled={!f.master} checked={f[key]} onChange={(e) => setFileOps({ [key]: e.target.checked })} />
                    <span>
                      {label}
                      <span className="dim settings-help">{help}</span>
                    </span>
                  </label>
                ))}
                <label className="settings-row">
                  <input
                    type="checkbox"
                    disabled={!f.master}
                    checked={f.newFileAnyType}
                    onChange={(e) => setFileOps({ newFileAnyType: e.target.checked })}
                  />
                  <span>
                    Allow creating files of any type
                    <span className="dim settings-help">Adds New file to the tree menu. Off: new files are notes (.md, .txt).</span>
                  </span>
                </label>
                <div className="dim settings-help settings-note">Cmd-Z undoes anything done here this session. Notes stay the only files you can edit.</div>
              </div>
            </section>
            <section>
              <div className="settings-title">Git</div>
              <div className="settings-row">
                <label>
                  <input type="checkbox" checked={g.autoSync} onChange={(e) => setAutoSync(e.target.checked)} />
                  Auto-sync every
                </label>
                <select value={g.syncMinutes} onChange={(e) => setSyncMinutes(Number(e.target.value))}>
                  {SYNC_INTERVALS.map((m) => <option key={m} value={m}>{m} min</option>)}
                </select>
              </div>
              <button
                className="settings-link"
                onClick={() => {
                  setOpen(false)
                  openGitAuthDialog()
                }}
              >
                Git sign-in...
              </button>
            </section>
            <section>
              <div className="settings-title">Display</div>
              <button
                className="settings-link"
                onClick={() => {
                  setOpen(false)
                  onShowHidden()
                }}
              >
                Hide system files...
              </button>
            </section>
            <WebPaneSettings onOpen={() => setOpen(false)} />
            <section>
              <div className="settings-title">What the AI sees</div>
              <label className="settings-row">
                <input type="checkbox" checked={aiPanels} onChange={(e) => setAiPanels(e.target.checked)} />
                <span>
                  Let the AI see my panels
                  <span className="dim settings-help">
                    It can take a picture of any pane on screen in Margin, web panes included. It cannot click, type or scroll in them. Off: only panes it opened.
                  </span>
                </span>
              </label>
            </section>
            <AgentPromptSection />
          </div>
        </>
      )}
    </span>
  )
}
