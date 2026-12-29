import { useEffect, useState } from 'react'
import { AgentPromptSection } from './ConnectClaude'
import { HiddenMenu } from './HiddenMenu'
import { KeybindsSection } from './KeybindsSettings'
import { openGitAuthDialog } from './lib/gitAuth'
import { setAutoSync, setSyncMinutes, useGit } from './lib/gitStore'
import { SYNC_INTERVALS } from './lib/persisted'
import { readyVersion } from './lib/releaseUpdate'
import type { FileOpsSettings } from './lib/settings'
import { matchAll, matcher, type Match } from './lib/settingsSearch'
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
  ['newFileAnyType', 'Allow creating files of any type', 'Adds New file to the tree menu. Off: new files are notes (.md, .txt).'],
]

/** The toolbar's Settings button and its box over the window: a search field, and the settings under it. A dot on the
 *  button says an update is ready; the Updates section, first in the box, says which. */
export function SettingsMenu({ updates }: { updates: Updates }) {
  const ready = readyVersion(updates.release)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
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
        aria-expanded={open}
        title={ready ? `Update ${ready} is ready` : undefined}
        onClick={() => {
          setQuery('')
          setOpen(!open)
        }}
      >
        Settings
        {ready && <span className="update-dot" aria-hidden="true" />}
      </button>
      {open && (
        <>
          <div className="modal-backdrop" onClick={() => setOpen(false)} />
          <div className={`menu-list settings${query.trim() ? ' searching' : ''}`} role="dialog" aria-modal="true" aria-label="Settings">
            <input
              className="settings-search"
              aria-label="Search settings"
              placeholder="Search settings"
              autoFocus
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="settings-scroll">
              <SettingsList query={query} updates={updates} close={() => setOpen(false)} />
            </div>
          </div>
        </>
      )}
    </span>
  )
}

/** The settings that match `query`, each usable in place, by category; every one when nothing is typed, the long parts
 *  then folded. `close` closes the box for what opens elsewhere: Git sign-in and a web pane. */
export function SettingsList({ query, updates, close }: { query: string; updates: Updates; close: () => void }) {
  const { aiPanels } = useSettings()
  const match = matcher(query)
  return (
    <>
      <div className="settings-list">
        {match('Updates check for update version install restart release') && <UpdateSection updates={updates} />}
        {match('Appearance theme dark light system colors') && (
          <section>
            <div className="settings-title">Appearance</div>
            <ThemeToggle />
          </section>
        )}
        <KeybindsSection match={match} />
        <FileOpsSection match={match} />
        <GitSection match={match} close={close} />
        {match('Display hide system files hidden .DS_Store custom patterns ignore') && (
          <section>
            <div className="settings-title">Display</div>
            <details open={match !== matchAll}>
              <summary>Hide system files</summary>
              <HiddenMenu />
            </details>
          </section>
        )}
        {match('What the AI sees: let the AI see my panels, picture, screenshot, privacy') && (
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
        )}
        <WebPaneSettings onOpen={close} match={match} />
        {match('For AI agents: copy agent prompt, Claude, MCP') && <AgentPromptSection />}
        <ShortcutsSection match={match} />
      </div>
      {match !== matchAll && <div className="dim settings-none" role="status">No setting matches "{query.trim()}".</div>}
    </>
  )
}

function FileOpsSection({ match }: { match: Match }) {
  const { fileOps: f } = useSettings()
  const switches = SWITCHES.filter(([, label, help]) => match(`File operations ${label} ${help}`))
  const master = match('File operations manage files tree read-only')
  if (!master && switches.length === 0) return null
  return (
    <section>
      <div className="settings-title">File operations</div>
      {/* A switch found while they are all off needs the one that turns them on. */}
      {(master || !f.master) && (
        <label className="settings-row master">
          <input type="checkbox" checked={f.master} onChange={(e) => setFileOps({ master: e.target.checked })} />
          <span>
            File operations
            <span className="dim settings-help">Manage files from the Files tree. Off: the tree is read-only.</span>
          </span>
        </label>
      )}
      <div className={`settings-group${f.master ? '' : ' off'}`}>
        {switches.map(([key, label, help]) => (
          <label key={key} className="settings-row" title={help}>
            <input type="checkbox" disabled={!f.master} checked={f[key]} onChange={(e) => setFileOps({ [key]: e.target.checked })} />
            <span>
              {label}
              <span className="dim settings-help">{help}</span>
            </span>
          </label>
        ))}
        <div className="dim settings-help settings-note">Cmd-Z undoes anything done here this session. Notes stay the only files you can edit.</div>
      </div>
    </section>
  )
}

function GitSection({ match, close }: { match: Match; close: () => void }) {
  const g = useGit()
  const sync = match('Git auto-sync every minutes fetch')
  const signIn = match('Git sign-in login GitHub 1Password SSH token')
  if (!sync && !signIn) return null
  return (
    <section>
      <div className="settings-title">Git</div>
      {sync && (
        <div className="settings-row">
          <label>
            <input type="checkbox" checked={g.autoSync} onChange={(e) => setAutoSync(e.target.checked)} />
            Auto-sync every
          </label>
          <select value={g.syncMinutes} onChange={(e) => setSyncMinutes(Number(e.target.value))}>
            {SYNC_INTERVALS.map((m) => <option key={m} value={m}>{m} min</option>)}
          </select>
        </div>
      )}
      {signIn && (
        <button
          className="settings-link"
          onClick={() => {
            close()
            openGitAuthDialog()
          }}
        >
          Git sign-in...
        </button>
      )}
    </section>
  )
}
