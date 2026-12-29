import { useEffect, useRef, useState } from 'react'
import { useAgentPromptRow } from './ConnectClaude'
import { CustomPatterns } from './HiddenMenu'
import { useKeybindGroup } from './KeybindsSettings'
import { openGitAuthDialog } from './lib/gitAuth'
import { setAutoSync, setSyncMinutes, useGit } from './lib/gitStore'
import { HIDDEN_CATEGORIES, withCategory } from './lib/hidden'
import { setHidden, useHidden } from './lib/hiddenStore'
import { SYNC_INTERVALS } from './lib/persisted'
import { readyVersion } from './lib/releaseUpdate'
import { moveIndex } from './lib/search'
import type { FileOpsSettings } from './lib/settings'
import { setAiPanels, setFileOps, useSettings } from './lib/settingsStore'
import { nextSetting, setThemeSetting, useThemeSetting, type ThemeSetting } from './lib/theme'
import { foundGroups, isField, paletteKey, placeOf, switchRow, type SettingGroup, type SettingRow } from './SettingRows'
import { useShortcutsRow } from './ToolbarExtras'
import { updateRow, type Updates } from './UpdateBar'
import { useWebPaneGroup } from './WebPaneSettings'

const THEMES: [ThemeSetting, string][] = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]

const FILE_OPS: [keyof FileOpsSettings, string, string][] = [
  ['move', 'Move', 'Drag and drop, cut and paste'],
  ['copy', 'Copy and duplicate', 'Option-drag, copy and paste, Duplicate'],
  ['rename', 'Rename', 'F2 or Enter on a selected item'],
  ['newFolder', 'New folder', 'Undoable new folders'],
  ['trash', 'Move to Trash', 'Delete or Cmd-Backspace; never deletes for good'],
  ['newFileAnyType', 'Allow creating files of any type', 'Adds New file to the tree menu. Off: new files are notes (.md, .txt).'],
]

/** The toolbar's Settings button and the palette it opens. A dot on the button says an update is ready; the Updates
 *  row, first in the palette, says which. */
export function SettingsMenu({ updates }: { updates: Updates }) {
  const ready = readyVersion(updates.release)
  const [open, setOpen] = useState(false)
  return (
    <span className="shortcuts-wrap">
      <button
        className={open ? 'on' : ''}
        aria-label={ready ? `Settings, update ${ready} ready` : undefined}
        aria-expanded={open}
        title={ready ? `Update ${ready} is ready` : undefined}
        onClick={() => setOpen(!open)}
      >
        Settings
        {ready && <span className="update-dot" aria-hidden="true" />}
      </button>
      {open && <SettingsPalette updates={updates} close={() => setOpen(false)} />}
    </span>
  )
}

/** Every setting as a row under a "Find a setting" field, built from the file search's parts. Up and Down move, Return
 *  changes, Escape closes. `close` is also called for what opens elsewhere: Git sign-in and a web pane. */
export function SettingsPalette({ updates, close }: { updates: Updates; close: () => void }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [unfolded, setUnfolded] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)

  const isOpen = (r: SettingRow) => r.unfolded || unfolded === r.id
  const toggle = (r: SettingRow) => setUnfolded(unfolded === r.id ? null : r.id)
  const groups = foundGroups(useSettingGroups(updates, query, close), query)
  const rows = groups.flatMap((g) => g.rows)
  const at = Math.max(0, rows.findIndex((r) => r.id === picked))
  const active = rows[at]

  // On the window, not the box: WebKit gives a clicked button no focus, so a press can come from the page itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The Install dialog is over the palette and has its own keys.
      const does = updates.asking ? null : paletteKey(e, placeOf(e.target, box.current, search.current))
      if (!does) return
      e.preventDefault()
      if (does === 'close') return close()
      if (does === 'run') return active?.fold && !active.unfolded ? toggle(active) : active?.run?.()
      setPicked(rows[moveIndex(at, does === 'down' ? 1 : -1, rows.length)]?.id ?? null)
      search.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    box.current?.querySelector('.search-row.active')?.scrollIntoView({ block: 'nearest' })
  }, [active?.id])

  const row = (r: SettingRow) => (
    <div key={r.id}>
      <div className={`search-row setting${r === active ? ' active' : ''}${r.off ? ' off' : ''}`} onClick={() => setPicked(r.id)}>
        <label className="setting-text" htmlFor={`setting-${r.id}`}>
          <span>{r.name}</span>
          <span className="dim settings-help">{r.help}</span>
          {r.note && <span className="dim settings-help" role="status">{r.note}</span>}
          {r.problem && <span className="settings-help bookmark-problem" role="alert">{r.problem}</span>}
        </label>
        <span className="setting-control">
          {r.control}
          {r.fold && !r.unfolded && (
            <button aria-expanded={isOpen(r)} aria-label={`${isOpen(r) ? 'Hide' : 'Show'} ${r.name}`} onClick={() => toggle(r)}>
              {isOpen(r) ? 'Hide' : 'Show'}
            </button>
          )}
        </span>
      </div>
      {r.fold && isOpen(r) && <div className="setting-fold">{r.fold}</div>}
    </div>
  )

  return (
    <>
      <div className="modal-backdrop" onClick={close} />
      <div ref={box} className="palette" role="dialog" aria-modal="true" aria-label="Settings">
        <input
          ref={search}
          className="search-input"
          aria-label="Find a setting"
          placeholder="Find a setting"
          autoFocus
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setPicked(null)
          }}
        />
        <div
          className="search-body"
          // After a click on a control, typing and the arrow keys go on in the search. A click by key (detail 0) keeps its focus.
          onClick={(e) => e.detail > 0 && !isField(e.target) && !(e.target as Element).closest('.setting-fold') && search.current?.focus()}
        >
          {groups.map((g) => (
            <section key={g.title}>
              <div className="search-group">{g.title}</div>
              {g.warning}
              {g.rows.map(row)}
            </section>
          ))}
          {rows.length === 0 && <div className="empty" role="status">No setting matches "{query.trim()}".</div>}
        </div>
      </div>
    </>
  )
}

/** Every setting, by category. */
function useSettingGroups(updates: Updates, query: string, close: () => void): SettingGroup[] {
  const { aiPanels, fileOps } = useSettings()
  const theme = useThemeSetting()
  const git = useGit()
  const hidden = useHidden()
  const keybinds = useKeybindGroup()
  const webPanes = useWebPaneGroup(close)
  const agentPrompt = useAgentPromptRow()
  const shortcuts = useShortcutsRow(query)
  const signIn = () => {
    close()
    openGitAuthDialog()
  }

  return [
    { title: 'Updates', rows: [updateRow(updates)] },
    {
      title: 'Appearance',
      rows: [
        {
          id: 'theme',
          name: 'Theme',
          help: 'System follows macOS',
          words: 'dark light colors',
          run: () => setThemeSetting(nextSetting(theme)),
          control: (
            <span className="seg" role="group" aria-label="Theme">
              {THEMES.map(([t, label]) => (
                <button key={t} className={theme === t ? 'on' : ''} aria-pressed={theme === t} onClick={() => setThemeSetting(t)}>{label}</button>
              ))}
            </span>
          ),
        },
      ],
    },
    keybinds,
    {
      title: 'File operations',
      rows: [
        switchRow(
          {
            id: 'fileops',
            name: 'File operations',
            help: 'Manage files from the Files tree; Cmd-Z undoes. Off: the tree is read-only.',
            // A switch found while they are all off needs the one that turns them on.
            also: fileOps.master ? [] : FILE_OPS.map(([, name, help]) => `File operations ${name} ${help}`),
          },
          fileOps.master,
          (master) => setFileOps({ master }),
        ),
        ...FILE_OPS.map(([key, name, help]) =>
          switchRow({ id: `fileops-${key}`, name, help, off: !fileOps.master }, fileOps[key], (on) => setFileOps({ [key]: on })),
        ),
      ],
    },
    {
      title: 'Git',
      rows: [
        switchRow({ id: 'autosync', name: 'Auto-sync', help: 'Fetches from the remote on a timer', words: 'every minutes' }, git.autoSync, setAutoSync),
        {
          id: 'syncminutes',
          name: 'Auto-sync every',
          help: 'How long to wait between two syncs',
          words: 'minutes interval',
          run: () => setSyncMinutes(SYNC_INTERVALS[(SYNC_INTERVALS.indexOf(git.syncMinutes) + 1) % SYNC_INTERVALS.length]),
          control: (
            <select id="setting-syncminutes" aria-label="Auto-sync every" value={git.syncMinutes} onChange={(e) => setSyncMinutes(Number(e.target.value))}>
              {SYNC_INTERVALS.map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          ),
        },
        {
          id: 'gitsignin',
          name: 'Git sign-in',
          help: 'For remotes that need a login: GitHub CLI, 1Password or SSH',
          words: 'token',
          run: signIn,
          control: <button onClick={signIn}>Sign in...</button>,
        },
      ],
    },
    {
      title: 'Hide system files',
      rows: [
        ...HIDDEN_CATEGORIES.map((c) =>
          switchRow({ id: `hide-${c.id}`, name: c.label, help: c.examples, words: 'display hidden ignore' }, hidden.categories[c.id], (on) =>
            setHidden(withCategory(hidden, c.id, on)),
          ),
        ),
        { id: 'hide-custom', name: 'Custom patterns', help: 'Your own names to hide', words: 'display hidden ignore', fold: <CustomPatterns autoFocus /> },
      ],
    },
    {
      title: 'What the AI sees',
      rows: [
        switchRow(
          {
            id: 'aipanels',
            name: 'Let the AI see my panels',
            help: 'It can take a picture of any pane on screen in Margin, web panes included. It cannot click, type or scroll in them. Off: only panes it opened.',
            words: 'screenshot privacy',
          },
          aiPanels,
          setAiPanels,
        ),
      ],
    },
    webPanes,
    { title: 'For AI agents', rows: [agentPrompt] },
    { title: 'Shortcuts', rows: [shortcuts] },
  ]
}
