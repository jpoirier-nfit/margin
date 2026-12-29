import { ask } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useState } from 'react'
import { WEB_PANE_AGENT_HELP } from './ConnectClaude'
import { closeWebPanes, openWebPane } from './lib/dock'
import { MAX_WEB_PANES } from './lib/panes'
import { getSettings, setWebBookmarks, setWebGestures, setWebPanes, useSettings } from './lib/settingsStore'
import { addBookmark, editBookmark, removeBookmark, setBookmarkLocked, type WebBookmark } from './lib/webBookmarks'
import { openWebPaneNotice } from './lib/webPanes'
import { LockMark } from './panes/WebPane'
import { switchRow, type SettingGroup, type SettingRow } from './SettingRows'

export const WEB_PANES_GUIDE = 'https://github.com/jpoirier-nfit/margin/blob/main/docs/WEB-PANES.md'

/** Opens a bookmark's web pane; the notice to show when nothing opened, else null. */
export function openBookmark(id: string): string | null {
  return openWebPaneNotice(openWebPane(id, getSettings().webBookmarks), MAX_WEB_PANES)
}

/** The "Allow web panes" switch. Off closes the open web panes, locked ones too; the bookmarks stay saved. */
export function switchWebPanes(on: boolean) {
  setWebPanes(on)
  if (!on) closeWebPanes()
}

/** Asks before a locked bookmark is deleted or unlocked. True means go ahead. */
export const confirmLockedChange = (b: WebBookmark, what: 'delete' | 'unlock'): Promise<boolean> =>
  ask(
    what === 'delete'
      ? `"${b.name}" is locked. Delete the bookmark? A pane open for it shows that it was removed.`
      : `Unlock "${b.name}"? Its pane then closes without asking.`,
    { title: 'Locked web pane', kind: 'warning', okLabel: what === 'delete' ? 'Delete' : 'Unlock', cancelLabel: 'Keep' },
  )

/** Deletes or unlocks a bookmark, asking first when it is locked; `confirm` is the question. */
export async function changeBookmark(id: string, what: 'delete' | 'unlock', confirm = confirmLockedChange): Promise<boolean> {
  const b = getSettings().webBookmarks.find((x) => x.id === id)
  if (!b || (b.locked && !(await confirm(b, what)))) return false
  const list = getSettings().webBookmarks
  setWebBookmarks(what === 'delete' ? removeBookmark(list, id) : setBookmarkLocked(list, id, false))
  return true
}

/** The "Web panes" part of the View menu: one item per bookmark. */
export function WebPaneMenu({ onOpen }: { onOpen: () => void }) {
  const { webBookmarks, webPanes } = useSettings()
  const [notice, setNotice] = useState<string | null>(null)
  if (!webPanes)
    return (
      <div className="hidden-menu">
        <div className="hidden-title">Web panes</div>
        <div className="dim hidden-help">{openWebPaneNotice('off', MAX_WEB_PANES)}</div>
      </div>
    )
  return (
    <div className="hidden-menu">
      <div className="hidden-title">Web panes</div>
      {webBookmarks.length === 0 && <div className="dim hidden-help">Add a bookmark in Settings to open a local web page here.</div>}
      {webBookmarks.map((b) => (
        <button
          key={b.id}
          title={b.url}
          onClick={() => {
            const n = openBookmark(b.id)
            setNotice(n)
            if (!n) onOpen()
          }}
        >
          <span className="menu-check">{b.locked && <LockMark />}</span>
          {b.name}
        </button>
      ))}
      {notice && <div className="dim hidden-help" role="status">{notice}</div>}
    </div>
  )
}

/** The web panes in Settings: the switch, the bookmarks, mouse gestures, and how to write a page. The warning stays with
 *  any of them. While web panes are off the switch is what the others need first, so it is found in their place. */
export function useWebPaneGroup(onOpen: () => void): SettingGroup {
  const { webBookmarks, webGestures, webPanes } = useSettings()
  const parts: SettingRow[] = [
    {
      id: 'bookmarks',
      name: `Bookmarks (${webBookmarks.length})`,
      help: 'Add, open, edit, lock or delete a local page',
      words: 'name address localhost',
      fold: <BookmarkEditor onOpen={onOpen} />,
    },
    switchRow(
      {
        id: 'webgestures',
        name: 'Mouse gestures',
        help: 'Hold the right button over a page and drag left to go back, right to go forward. A plain right click still opens the menu, when you release.',
      },
      webGestures,
      setWebGestures,
    ),
    { id: 'webguide', name: 'How to write a web pane', help: 'Serve a page on this Mac and show it in a pane', words: 'guide', fold: <WebPaneGuide /> },
  ]
  return {
    title: 'Web panes',
    warning: (
      <div className="settings-help web-warning"><strong>Do not use a web pane as a full browser.</strong> For security, connect only to local services and things you control. Use your normal browser for everything else.</div>
    ),
    rows: [
      switchRow(
        {
          id: 'webpanes',
          name: 'Allow web panes',
          help: 'Off: open web panes close, locked ones too, and none can open. Your bookmarks are kept and come back when you turn this on.',
          also: webPanes ? [] : parts.map((p) => `Web panes ${p.name} ${p.help} ${p.words ?? ''}`),
        },
        webPanes,
        switchWebPanes,
      ),
      ...(webPanes ? parts : []),
    ],
  }
}

function WebPaneGuide() {
  return (
    <div className="settings-help web-guide">
      <p>Serve a page on your machine, bound to 127.0.0.1, for example <code>python3 -m http.server 8080 --bind 127.0.0.1</code> in its folder, then add <code>http://127.0.0.1:8080/</code> under Bookmarks.</p>
      <p>The page runs in a sandboxed frame: no Margin APIs, no popups, no downloads, and it cannot leave the allowed addresses. Its own fetches to the same server need no CORS setup. Only the pane in front is loaded; Reload loads the bookmark's address again.</p>
      <p>{WEB_PANE_AGENT_HELP}</p>
      <button type="button" onClick={() => void openUrl(WEB_PANES_GUIDE)}>Read the full guide</button>
    </div>
  )
}

/** Under Bookmarks in Settings: add, open, edit, delete and lock them. */
export function BookmarkEditor({ onOpen }: { onOpen: () => void }) {
  const { webBookmarks } = useSettings()
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const clear = () => {
    setEditing(null)
    setName('')
    setUrl('')
    setProblem(null)
  }
  const save = () => {
    const list = getSettings().webBookmarks
    const { webBookmarkSeq } = getSettings()
    const r = editing ? { ...editBookmark(list, editing, { name, url }), seq: webBookmarkSeq } : addBookmark(list, { name, url }, webBookmarkSeq)
    if (!r.ok) return setProblem(r.reason)
    setWebBookmarks(r.list, r.seq)
    clear()
  }

  return (
    <>
      <div className="dim settings-help">Local web pages (http or https on 127.0.0.1 or localhost) shown in a pane, for servers you run and trust. A page there cannot call Margin or reach the Claude bridge; see the web panes guide for what it can still learn about your files.</div>
      <ul className="bookmarks">
        {webBookmarks.map((b) => (
          <li key={b.id} className={editing === b.id ? 'on' : ''}>
            <span className="bookmark-text">
              <span className="bookmark-name">{b.locked && <LockMark />}{b.name}</span>
              <span className="dim ellipsis settings-help" title={b.url}>{b.url}</span>
            </span>
            <label title="Locked: the pane's tab shows a lock, its x asks first, and Reset layout keeps it">
              <input
                type="checkbox"
                checked={b.locked}
                onChange={(e) =>
                  e.target.checked ? setWebBookmarks(setBookmarkLocked(getSettings().webBookmarks, b.id, true)) : void changeBookmark(b.id, 'unlock')
                }
              />
              Lock
            </label>
            <button
              onClick={() => {
                const n = openBookmark(b.id)
                setProblem(n)
                if (!n) onOpen()
              }}
            >
              Open
            </button>
            <button
              onClick={() => {
                setEditing(b.id)
                setName(b.name)
                setUrl(b.url)
                setProblem(null)
              }}
            >
              Edit
            </button>
            <button
              title="Delete this bookmark; a pane open for it shows that it was removed"
              onClick={() =>
                void changeBookmark(b.id, 'delete').then((gone) => {
                  if (gone && editing === b.id) clear()
                })
              }
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
      <form
        className="bookmark-form"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <input aria-label="Bookmark name" placeholder="Name" autoFocus value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        <input aria-label="Bookmark address" placeholder="http://127.0.0.1:8080/" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} />
        <button type="submit">{editing ? 'Save' : 'Add'}</button>
        {editing && <button type="button" onClick={clear}>Cancel</button>}
      </form>
      <div className="dim settings-help">Only pages on this Mac: localhost or 127.0.0.1.</div>
      {problem && <div className="settings-help bookmark-problem" role="alert">{problem}</div>}
    </>
  )
}
