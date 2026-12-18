import { openUrl } from '@tauri-apps/plugin-opener'
import { useState } from 'react'
import { openWebPane } from './lib/dock'
import { MAX_WEB_PANES } from './lib/panes'
import { getSettings, setWebBookmarks, useSettings } from './lib/settingsStore'
import { addBookmark, editBookmark, removeBookmark, setBookmarkLocked } from './lib/webBookmarks'
import { openWebPaneNotice } from './lib/webPanes'
import { LockMark } from './panes/WebPane'

export const WEB_PANES_GUIDE = 'https://github.com/jpoirier-nfit/margin/blob/main/docs/WEB-PANES.md'

/** Opens a bookmark's web pane; the notice to show when nothing opened, else null. */
export function openBookmark(id: string): string | null {
  return openWebPaneNotice(openWebPane(id, getSettings().webBookmarks), MAX_WEB_PANES)
}

/** The "Web panes" part of the View menu: one item per bookmark. */
export function WebPaneMenu({ onOpen }: { onOpen: () => void }) {
  const { webBookmarks } = useSettings()
  const [notice, setNotice] = useState<string | null>(null)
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

/** The "Web panes" section of Settings: add, edit, delete and lock bookmarks, and how to write a page for one. */
export function WebPaneSettings({ onOpen }: { onOpen: () => void }) {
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
    const r = editing ? editBookmark(list, editing, { name, url }) : addBookmark(list, { name, url })
    if (!r.ok) return setProblem(r.reason)
    setWebBookmarks(r.list)
    clear()
  }

  return (
    <section>
      <div className="settings-title">Web panes</div>
      <div className="dim settings-help">Local web pages (http or https on 127.0.0.1, localhost or [::1]) shown in a pane. A page there gets no access to Margin, your files or the Claude bridge.</div>
      <ul className="bookmarks">
        {webBookmarks.map((b) => (
          <li key={b.id} className={editing === b.id ? 'on' : ''}>
            <span className="bookmark-text">
              <span className="bookmark-name">{b.locked && <LockMark />}{b.name}</span>
              <span className="dim ellipsis settings-help" title={b.url}>{b.url}</span>
            </span>
            <label title="Locked: the pane's tab shows a lock, its x asks first, and Reset layout keeps it">
              <input type="checkbox" checked={b.locked} onChange={(e) => setWebBookmarks(setBookmarkLocked(getSettings().webBookmarks, b.id, e.target.checked))} />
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
              onClick={() => {
                setWebBookmarks(removeBookmark(getSettings().webBookmarks, b.id))
                if (editing === b.id) clear()
              }}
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
        <input aria-label="Bookmark name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        <input aria-label="Bookmark address" placeholder="http://127.0.0.1:8080/" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} />
        <button type="submit">{editing ? 'Save' : 'Add'}</button>
        {editing && <button type="button" onClick={clear}>Cancel</button>}
      </form>
      {problem && <div className="settings-help bookmark-problem" role="alert">{problem}</div>}
      <details className="settings-help web-guide">
        <summary>How to write a web pane</summary>
        <p>Serve a page on your machine, bound to 127.0.0.1, for example <code>python3 -m http.server 8080 --bind 127.0.0.1</code> in its folder, then add <code>http://127.0.0.1:8080/</code> here.</p>
        <p>The page runs in a sandboxed frame: no Margin APIs, no popups, no downloads, and it cannot leave the allowed addresses. Its own fetches to the same server need no CORS setup. Only the pane in front is loaded; Reload loads the bookmark's address again.</p>
        <button type="button" className="settings-link" onClick={() => void openUrl(WEB_PANES_GUIDE)}>Read the full guide</button>
      </details>
    </section>
  )
}
