import type { IDockviewPanelProps } from 'dockview-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { addFilesPane } from '../lib/dock'
import { api, type Entry } from '../lib/api'
import { TREE_PANE } from '../lib/panes'
import {
  activatePane, expand, onFsChanged, openDir, openFile, paneView, select, setCreating, setEditPath, setRoot, useApp,
} from '../lib/store'
import type { PaneView } from '../lib/treePanes'

interface MenuState {
  x: number
  y: number
  dir: string
}

/** The inline "name it" row shown inside the folder that will receive the new note or folder. */
function NewRow({ parent, depth }: { parent: string; depth: number }) {
  const app = useApp()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const kind = app.creating?.kind ?? 'note'
  const submitted = useRef(false)

  const submit = async () => {
    if (!app.root || submitted.current) return
    submitted.current = true
    try {
      const path =
        kind === 'note'
          ? await api.createNote(app.root, parent, name)
          : await api.createFolder(app.root, parent, name)
      setCreating(null)
      expand(parent)
      onFsChanged([path])
      if (kind === 'note') {
        select(path)
        setEditPath(path)
      } else expand(path)
    } catch (e) {
      submitted.current = false
      setError(String(e))
    }
  }

  return (
    <div className="tree-new" style={{ paddingLeft: 8 + depth * 14 }}>
      <input
        autoFocus
        value={name}
        placeholder={kind === 'note' ? 'Note name (.md)' : 'Folder name'}
        onChange={(e) => {
          setName(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void submit()
          if (e.key === 'Escape') setCreating(null)
        }}
        onBlur={() => !submitted.current && !error && setCreating(null)}
      />
      {error && <span className="err">{error.replace(/^Error: /, '')}</span>}
    </div>
  )
}

function Node({ entry, depth, view, onMenu, parentHidden = false }: {
  entry: Entry
  depth: number
  view: PaneView
  onMenu: (m: MenuState) => void
  parentHidden?: boolean
}) {
  const app = useApp()
  const open = entry.is_dir && view.expanded.includes(entry.path)
  const [children, setChildren] = useState<Entry[]>([])

  useEffect(() => {
    if (!open) return
    let live = true
    api
      .listDir(entry.path, app.respectIgnore)
      .then((c) => live && setChildren(c))
      .catch(() => live && setChildren([]))
    return () => {
      live = false
    }
  }, [open, entry.path, app.respectIgnore, app.tick])

  const git = app.git[entry.path]
  const dirty = entry.is_dir && app.dirtyDirs.has(entry.path)
  const selected = app.selected === entry.path || view.cursor === entry.path
  const dim = entry.hidden || parentHidden

  return (
    <>
      <div
        className={`tree-row${selected ? ' selected' : ''}${dim ? ' hidden-file' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => (entry.is_dir ? openDir(entry.path) : select(entry.path))}
        onDoubleClick={() => !entry.is_dir && openFile(entry.path, true)}
        onContextMenu={(e) => {
          if (!entry.is_dir) return
          e.preventDefault()
          onMenu({ x: e.clientX, y: e.clientY, dir: entry.path })
        }}
        title={entry.path}
      >
        <span className="caret">{entry.is_dir ? (open ? '▾' : '▸') : ''}</span>
        <span className={`name${git ? ` git-${git}` : ''}`}>{entry.name}</span>
        {git && <span className={`badge git-${git}`}>{git[0].toUpperCase()}</span>}
        {dirty && <span className="dot" />}
      </div>
      {open && app.creating?.parent === entry.path && <NewRow parent={entry.path} depth={depth + 1} />}
      {open && children.map((c) => <Node key={c.path} entry={c} depth={depth + 1} view={view} onMenu={onMenu} parentHidden={dim} />)}
    </>
  )
}

export function TreePane({ api: panel }: IDockviewPanelProps) {
  const paneId = panel.id
  const app = useApp()
  const view = paneView(app, paneId)
  const root = view.root
  const crowded = Object.keys(app.panes).length > 0
  const [top, setTop] = useState<Entry[]>([])
  const [menu, setMenu] = useState<MenuState | null>(null)

  useEffect(() => {
    if (!root) return setTop([])
    let live = true
    api
      .listDir(root, app.respectIgnore)
      .then((c) => live && setTop(c))
      .catch(() => live && setTop([]))
    return () => {
      live = false
    }
  }, [root, app.respectIgnore, app.tick])

  useEffect(() => {
    if (paneId !== TREE_PANE && root) panel.setTitle(`Files: ${root.slice(root.lastIndexOf('/') + 1) || root}`)
  }, [paneId, root, panel])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  if (!root) return <div className="empty" onMouseDownCapture={() => activatePane(paneId)}>Set a root folder above.</div>

  const selectedDir = app.selected?.startsWith(`${root}/`) ? app.selected.slice(0, app.selected.lastIndexOf('/')) : root
  const startCreating = (parent: string, kind: 'note' | 'folder') => {
    expand(parent)
    setCreating({ parent, kind })
  }

  return (
    <div
      className={`tree-wrap${crowded && app.activePane === paneId ? ' active-pane' : ''}`}
      onMouseDownCapture={() => activatePane(paneId)}
    >
      <div className="tree-head">
        <button onClick={() => startCreating(selectedDir, 'note')} title={`New note in ${selectedDir}`}>
          New note
        </button>
        <button onClick={() => startCreating(selectedDir, 'folder')} title={`New folder in ${selectedDir}`}>
          New folder
        </button>
      </div>
      <div className="tree" onContextMenu={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          setMenu({ x: e.clientX, y: e.clientY, dir: root })
        }
      }}>
        {app.creating?.parent === root && <NewRow parent={root} depth={0} />}
        {top.map((e) => (
          <Node key={e.path} entry={e} depth={0} view={view} onMenu={setMenu} />
        ))}
      </div>
      {menu && createPortal(
        <div className="ctx" style={{ left: menu.x, top: menu.y }}>
          <button onClick={() => startCreating(menu.dir, 'note')}>New note here</button>
          <button onClick={() => startCreating(menu.dir, 'folder')}>New folder here</button>
          {menu.dir !== root && <button onClick={() => void setRoot(menu.dir)}>Set as root</button>}
          <button onClick={() => addFilesPane(menu.dir)}>Open in new pane</button>
        </div>,
        document.body,
      )}
    </div>
  )
}
