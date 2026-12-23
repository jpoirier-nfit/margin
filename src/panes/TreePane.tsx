import type { IDockviewPanelProps } from 'dockview-react'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { addFilesPane } from '../lib/dock'
import { api, type Entry } from '../lib/api'
import { showsUpRow } from '../lib/crumbs'
import { useHomeDir } from '../lib/home'
import { paneNav } from '../lib/paneNav'
import { visibleRows } from '../FileOpsUI'
import {
  getFileOps, noteMade, pasteInto, perform, redo, selectionOf, setClipboard, setSelection, showToast, startRename, stopRename, transfer,
  undo, useFileOps,
} from '../lib/fileOpsStore'
import type { FileAction } from '../lib/fileOps'
import { withShowInTree } from '../lib/hidden'
import { setHidden, useHidden } from '../lib/hiddenStore'
import { isTextEntry } from '../lib/keys'
import { endFolderDrag, startFolderDrag } from '../lib/viewMenus'
import { baseNameRange, nameError } from '../lib/names'
import { errorText } from '../lib/opText'
import { useSettings } from '../lib/settingsStore'
import type { FileOpsSettings } from '../lib/settings'
import {
  activatePane, clearRevealTo, expand, onFsChanged, openDir, openFile, paneView, select, setCreating, setEditPath, setRoot, treeMarks, useApp,
} from '../lib/store'
import { clipboardForTree, menuItems, treeKey, type MenuId, type MenuTarget } from '../lib/treeMenu'
import {
  clickSelection, contextSelection, dropTarget, emptySelection, nameOf, parentOf, pasteTarget, selectAll, topLevel,
  type DropOver, type TreeSelection,
} from '../lib/treeSelection'
import { allHiddenNote, filterOf, treeRows, type TreeFilter } from '../lib/treeFilter'
import type { PaneView } from '../lib/treePanes'
import { Breadcrumb } from './Breadcrumb'
import { UpRow } from './UpRow'

interface MenuState {
  x: number
  y: number
  targets: MenuTarget[]
}

/** What one pane's rows need to draw and handle file operations. */
export interface RowContext {
  pane: string
  root: string
  flags: FileOpsSettings
  sel: TreeSelection
  /** Which listed entries are drawn; hidden rows that are not drawn are out of Cmd-A and Shift ranges too. */
  filter: TreeFilter
  cut: Set<string>
  dropDir: string | null
  onRowClick: (e: ReactMouseEvent, entry: Entry) => void
  onMenu: (e: ReactMouseEvent, entry: Entry) => void
  onDragStart: (e: DragEvent, entry: Entry) => void
  onDragOver: (e: DragEvent, over: DropOver) => void
  onDrop: (e: DragEvent) => void
}

/** The paths being dragged from a files pane; drag data cannot be read during dragover. */
let dragging: string[] | null = null

/** Makes the note, folder or file a "name it" row names in `parent` and returns its path. With file operations on
 *  it goes through them so Undo covers it; otherwise the notes rules apply. New note always makes a note; only
 *  New file takes any name. Either way the tree keeps the new item on screen for the session. */
export async function createNamed(
  root: string, parent: string, kind: 'note' | 'folder' | 'file', name: string, pane: string, viaOps: boolean,
): Promise<string> {
  if (viaOps) {
    const action: FileAction = kind === 'folder'
      ? { op: 'createFolder', parent, name }
      : { op: 'createFile', parent, name, ...(kind === 'file' && { anyType: true }) }
    const record = await perform(root, action, pane, true)
    return record.items[0]?.to ?? parent
  }
  const path = kind === 'folder' ? await api.createFolder(root, parent, name) : await api.createNote(root, parent, name)
  noteMade([path])
  onFsChanged([path])
  return path
}

/** The inline "name it" row shown inside the folder that will receive the new note, folder or file. */
function NewRow({ parent, depth, pane, flags }: { parent: string; depth: number; pane: string; flags: FileOpsSettings }) {
  const app = useApp()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const kind = app.creating?.kind ?? 'note'
  const submitted = useRef(false)

  const submit = async () => {
    if (!app.root || submitted.current) return
    submitted.current = true
    try {
      const path = await createNamed(app.root, parent, kind, name, pane, flags.master)
      setCreating(null)
      expand(parent)
      if (kind === 'folder') expand(path)
      else {
        select(path)
        if (kind === 'note') setEditPath(path)
      }
    } catch (e) {
      submitted.current = false
      setError(errorText(e))
    }
  }

  const placeholder = kind === 'note' ? 'Note name (.md)' : kind === 'file' ? 'File name, any type' : 'Folder name'
  return (
    <div className="tree-new" style={{ paddingLeft: 8 + depth * 14 }}>
      <input
        autoFocus
        value={name}
        placeholder={placeholder}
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
      {error && <span className="err">{error}</span>}
    </div>
  )
}

/** The name field of a row being renamed: the base name starts selected, Enter renames, Esc cancels. */
function RenameField({ entry, ctx }: { entry: Entry; ctx: RowContext }) {
  const [name, setName] = useState(entry.name)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  const busy = useRef(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    el.setSelectionRange(...baseNameRange(entry.name, entry.is_dir))
  }, [entry.name, entry.is_dir])

  const done = () => {
    stopRename()
    document.querySelector<HTMLElement>(`[data-tree-pane="${CSS.escape(ctx.pane)}"]`)?.focus()
  }
  const submit = async () => {
    if (busy.current) return
    const problem = nameError(name)
    if (problem) return setError(problem)
    if (name.trim() === entry.name) return done()
    busy.current = true
    try {
      await perform(ctx.root, { op: 'rename', path: entry.path, newName: name }, ctx.pane, true)
      done()
    } catch (e) {
      setError(errorText(e))
    } finally {
      busy.current = false
    }
  }
  return (
    <span className="rename">
      <input
        ref={ref}
        value={name}
        spellCheck={false}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          setName(e.target.value)
          setError(nameError(e.target.value))
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') void submit()
          if (e.key === 'Escape') done()
        }}
        onBlur={() => !busy.current && stopRename()}
      />
      {error && <span className="err">{error}</span>}
    </span>
  )
}

function Node({ entry, depth, view, ctx, parentHidden = false }: {
  entry: Entry
  depth: number
  view: PaneView
  ctx: RowContext
  parentHidden?: boolean
}) {
  const app = useApp()
  const { renaming } = useFileOps()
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

  // A path the owner revealed (a click on the preview header's path) scrolls its row into view once it is shown,
  // in the active files pane only.
  const rowRef = useRef<HTMLDivElement>(null)
  const revealHere = app.revealTo?.path === entry.path && ctx.pane === app.activePane
  useEffect(() => {
    if (!revealHere) return
    rowRef.current?.scrollIntoView?.({ block: 'nearest' })
    clearRevealTo()
  }, [revealHere, app.revealTo?.nonce])

  const ops = ctx.flags.master
  const git = app.git[entry.path]
  const dirty = entry.is_dir && app.dirtyDirs.has(entry.path)
  const selected = ops && ctx.sel.paths.length
    ? ctx.sel.paths.includes(entry.path)
    : treeMarks(app, view.cursor, entry.path)
  const dim = entry.hidden || parentHidden
  const isRenaming = ops && renaming?.pane === ctx.pane && renaming.path === entry.path
  const classes = ['tree-row']
  if (selected) classes.push('selected')
  if (dim) classes.push('hidden-file')
  if (ops && ctx.cut.has(entry.path)) classes.push('cut')
  if (ops && ctx.dropDir === entry.path) classes.push('drop-target')

  return (
    <>
      <div
        ref={rowRef}
        className={classes.join(' ')}
        style={{ paddingLeft: 8 + depth * 14 }}
        data-path={entry.path}
        data-dir={entry.is_dir ? '1' : undefined}
        draggable={ops && (ctx.flags.move || ctx.flags.copy) && !isRenaming}
        onClick={(e) => ctx.onRowClick(e, entry)}
        onDoubleClick={() => !entry.is_dir && openFile(entry.path, true)}
        onContextMenu={(e) => ctx.onMenu(e, entry)}
        onDragStart={(e) => ctx.onDragStart(e, entry)}
        onDragOver={(e) => ctx.onDragOver(e, { path: entry.path, isDir: entry.is_dir })}
        onDrop={ctx.onDrop}
        title={entry.path}
      >
        <span className="caret">{entry.is_dir ? (open ? '▾' : '▸') : ''}</span>
        {isRenaming
          ? <RenameField entry={entry} ctx={ctx} />
          : <span className={`name${git ? ` git-${git}` : ''}`}>{entry.name}</span>}
        {git && <span className={`badge git-${git}`}>{git[0].toUpperCase()}</span>}
        {dirty && <span className="dot" />}
      </div>
      {open && app.creating?.parent === entry.path && <NewRow parent={entry.path} depth={depth + 1} pane={ctx.pane} flags={ctx.flags} />}
      {open && <TreeRows entries={children} depth={depth + 1} view={view} ctx={ctx} parentHidden={dim} />}
    </>
  )
}

/** One folder listing's rows: the entries the pane's filter draws, each with its open children. */
export function TreeRows({ entries, depth, view, ctx, parentHidden = false }: {
  entries: Entry[]
  depth: number
  view: PaneView
  ctx: RowContext
  parentHidden?: boolean
}) {
  return <>{treeRows(entries, ctx.filter).map((e) => <Node key={e.path} entry={e} depth={depth} view={view} ctx={ctx} parentHidden={parentHidden} />)}</>
}

/** The root listing's rows, and when the filter leaves out every entry, a note that turns hidden files on. */
export function RootRows({ entries, view, ctx }: { entries: Entry[]; view: PaneView; ctx: RowContext }) {
  const hidden = useHidden()
  const note = allHiddenNote(entries, ctx.filter)
  return (
    <>
      <TreeRows entries={entries} depth={0} view={view} ctx={ctx} />
      {note && (
        <button className="hidden-note tree-hidden-note" onClick={() => setHidden(withShowInTree(hidden, true))}>
          {note}
        </button>
      )}
    </>
  )
}

/** Builds the drag image: the first name and, for several items, a count badge. */
function dragGhost(e: DragEvent, paths: string[]) {
  const ghost = document.createElement('div')
  ghost.className = 'drag-ghost'
  ghost.textContent = nameOf(paths[0])
  if (paths.length > 1) {
    const badge = document.createElement('span')
    badge.className = 'drag-count'
    badge.textContent = String(paths.length)
    ghost.appendChild(badge)
  }
  document.body.appendChild(ghost)
  e.dataTransfer.setDragImage(ghost, 14, 14)
  setTimeout(() => ghost.remove(), 0)
}

export function TreePane({ api: panel }: IDockviewPanelProps) {
  const paneId = panel.id
  const app = useApp()
  const { fileOps: flags } = useSettings()
  const fo = useFileOps()
  const { showInTree } = useHidden()
  const view = paneView(app, paneId)
  const root = view.root
  const crowded = Object.keys(app.panes).length > 0
  const [top, setTop] = useState<Entry[]>([])
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [dropDir, setDropDir] = useState<string | null>(null)
  const [dropHint, setDropHint] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const home = useHomeDir()
  const ops = flags.master
  const sel = selectionOf(fo, paneId)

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

  // The backend runs file operations only in a root a pane has open.
  useEffect(() => {
    if (root) void api.registerRoot(root).catch(() => undefined)
  }, [root])

  // A file the owner opened from elsewhere (search, Recent, a tab) replaces a selection it is not part of; a file the
  // AI opened leaves it alone.
  useEffect(() => {
    const s = selectionOf(getFileOps(), paneId)
    if (app.selected && app.selectedBy === 'owner' && s.paths.length && !s.paths.includes(app.selected)) setSelection(paneId, emptySelection)
  }, [app.selected, app.selectedBy, paneId])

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

  // Keeps the context menu inside the window.
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el || !menu) return
    const r = el.getBoundingClientRect()
    el.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4))}px`
    el.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4))}px`
  }, [menu])

  // Cut, copy and paste arrive as clipboard events, from the keys or from the Edit menu.
  useEffect(() => {
    if (!ops || !root) return
    const mine = () => {
      const el = document.activeElement
      const inTree = el instanceof HTMLElement && el.closest<HTMLElement>('[data-tree-pane]')?.dataset.treePane === paneId
      return clipboardForTree(isTextEntry(el), inTree)
    }
    const allow = (e: Event) => mine() && e.preventDefault()
    const onClip = (e: ClipboardEvent) => {
      if (!mine()) return
      e.preventDefault()
      const paths = selectionOf(getFileOps(), paneId).paths
      if (e.type === 'paste') {
        if (paths.length > 1) return showToast('Select one folder to paste into.', 'error')
        return void pasteInto(root, pasteTarget(single(paths), root), paneId)
      }
      if (e.type === 'cut' ? !flags.move : !flags.copy) return
      setClipboard(e.type === 'cut' ? 'cut' : 'copy', paths)
      e.clipboardData?.setData('text/plain', paths.join('\n'))
    }
    const events = ['cut', 'copy', 'paste'] as const
    events.forEach((t) => document.addEventListener(t, onClip))
    events.forEach((t) => document.addEventListener(`before${t}`, allow))
    return () => {
      events.forEach((t) => document.removeEventListener(t, onClip))
      events.forEach((t) => document.removeEventListener(`before${t}`, allow))
    }
  }, [ops, root, paneId, flags.move, flags.copy])

  if (!root) return <div className="empty" onMouseDownCapture={() => activatePane(paneId)}>Set a root folder above.</div>

  const isDirRow = (path: string) =>
    !!document.querySelector(`[data-tree-pane="${CSS.escape(paneId)}"] [data-path="${CSS.escape(path)}"][data-dir]`)
  function single(paths: string[]): MenuTarget | null {
    return paths.length === 1 ? { path: paths[0], isDir: isDirRow(paths[0]) } : null
  }

  const selectedDir = app.selected?.startsWith(`${root}/`) ? app.selected.slice(0, app.selected.lastIndexOf('/')) : root
  const startCreating = (parent: string, kind: 'note' | 'folder' | 'file') => {
    expand(parent)
    setCreating({ parent, kind })
  }
  const clearDrop = () => {
    setDropDir(null)
    setDropHint(null)
  }

  const ctx: RowContext = {
    pane: paneId,
    root,
    flags,
    sel,
    filter: filterOf(paneId, showInTree, fo, app, view),
    cut: new Set(fo.clipboard?.mode === 'cut' ? fo.clipboard.paths : []),
    dropDir,
    onRowClick: (e, entry) => {
      if (ops && (e.metaKey || e.shiftKey)) {
        setSelection(paneId, clickSelection(sel, entry.path, { meta: e.metaKey, shift: e.shiftKey }, visibleRows(paneId)))
        return
      }
      if (ops) setSelection(paneId, clickSelection(sel, entry.path, { meta: false, shift: false }, []))
      if (entry.is_dir) openDir(entry.path)
      else select(entry.path)
    },
    onMenu: (e, entry) => {
      e.preventDefault()
      e.stopPropagation()
      if (!ops) return setMenu({ x: e.clientX, y: e.clientY, targets: [{ path: entry.path, isDir: entry.is_dir }] })
      const next = contextSelection(sel, entry.path)
      setSelection(paneId, next)
      setMenu({ x: e.clientX, y: e.clientY, targets: next.paths.map((p) => ({ path: p, isDir: p === entry.path ? entry.is_dir : isDirRow(p) })) })
    },
    onDragStart: (e, entry) => {
      if (!ops) return e.preventDefault()
      const paths = sel.paths.includes(entry.path) ? topLevel(sel.paths) : [entry.path]
      if (!sel.paths.includes(entry.path)) setSelection(paneId, { paths, anchor: entry.path })
      dragging = paths
      startFolderDrag(paths, entry)
      e.dataTransfer.effectAllowed = flags.move && flags.copy ? 'copyMove' : flags.move ? 'move' : 'copy'
      e.dataTransfer.setData('text/plain', paths.join('\n'))
      dragGhost(e, paths)
    },
    onDragOver: (e, over) => {
      if (!ops || !dragging) return
      e.stopPropagation()
      const copy = flags.copy && (e.altKey || !flags.move)
      const drop = dropTarget(dragging, over, root, copy)
      if (drop.ok) {
        e.preventDefault()
        e.dataTransfer.dropEffect = copy ? 'copy' : 'move'
        setDropDir(drop.dir)
        setDropHint(null)
      } else {
        e.dataTransfer.dropEffect = 'none'
        setDropDir(null)
        setDropHint(drop.reason)
      }
    },
    onDrop: (e) => {
      if (!ops || !dragging) return
      e.preventDefault()
      e.stopPropagation()
      const paths = dragging
      const dir = dropDir
      const copy = flags.copy && (e.altKey || !flags.move)
      dragging = null
      clearDrop()
      if (dir) void transfer(root, copy ? 'copy' : 'move', paths, dir, paneId)
    },
  }

  const onTreeKey = (e: React.KeyboardEvent) => {
    if (!ops) return
    const cmd = treeKey(e, isTextEntry(e.target))
    if (!cmd) return
    const paths = sel.paths
    if (cmd === 'selectAll') setSelection(paneId, selectAll(visibleRows(paneId)))
    else if (cmd === 'clear') setSelection(paneId, emptySelection)
    else if (cmd === 'rename') {
      if (paths.length !== 1 || !flags.rename) return
      startRename(paneId, paths[0])
    } else if (cmd === 'trash') {
      if (!paths.length || !flags.trash) return
      void perform(root, { op: 'trash', paths }, paneId).catch(() => undefined)
    }
    e.preventDefault()
  }

  const runMenu = (id: MenuId, targets: MenuTarget[]) => {
    const paths = targets.map((t) => t.path)
    const one = targets.length === 1 ? targets[0] : null
    const folder = pasteTarget(one ?? null, root)
    const quietly = (p: Promise<unknown>) => void p.catch(() => undefined)
    switch (id) {
      case 'undo': return void undo()
      case 'redo': return void redo()
      case 'newNote': return startCreating(folder, 'note')
      case 'newFile': return startCreating(folder, 'file')
      case 'newFolder': return startCreating(folder, 'folder')
      case 'rename': return one && startRename(paneId, one.path)
      case 'duplicate':
        return quietly(perform(root, one ? { op: 'duplicate', path: one.path } : { op: 'copy', sources: paths, destDir: parentOf(paths[0]), conflict: 'keep_both' }, paneId))
      case 'cut': return setClipboard('cut', paths)
      case 'copy': return setClipboard('copy', paths)
      case 'paste': return void pasteInto(root, folder, paneId)
      case 'trash': return quietly(perform(root, { op: 'trash', paths }, paneId))
      case 'reveal': return void revealItemInDir(paths.length ? paths : root)
      case 'copyPath': return void navigator.clipboard.writeText((paths.length ? paths : [root]).join('\n'))
      case 'setRoot': return one && void setRoot(one.path)
      case 'newPane': return void addFilesPane(one?.path ?? root)
    }
  }

  // After going up or to a breadcrumb folder, keys go to the tree, whose rows are the new root's.
  const nav = paneNav(paneId, () => document.querySelector<HTMLElement>(`[data-tree-pane="${CSS.escape(paneId)}"]`)?.focus())

  const entries = menu
    ? menuItems({ flags, root, targets: menu.targets, clipboard: fo.clipboard, undo: fo.undoLabel, redo: fo.redoLabel })
    : []

  return (
    <div
      className={`tree-wrap${crowded && app.activePane === paneId ? ' active-pane' : ''}`}
      onMouseDownCapture={() => activatePane(paneId)}
      onKeyDown={nav.onKeyDown}
    >
      <Breadcrumb root={root} home={home} onGo={nav.goTo} onUp={nav.up} />
      <div className="tree-head">
        <button onClick={() => startCreating(selectedDir, 'note')} title={`New note in ${selectedDir}`}>
          New note
        </button>
        <button
          disabled={ops && !flags.newFolder}
          onClick={() => startCreating(selectedDir, 'folder')}
          title={ops && !flags.newFolder ? 'New folder is off in Settings.' : `New folder in ${selectedDir}`}
        >
          New folder
        </button>
        {ops && (
          <span className="tree-undo">
            <button disabled={!fo.undoLabel || fo.busy} title={fo.undoLabel ? `Undo ${fo.undoLabel} (Cmd-Z)` : 'Nothing to undo'} onClick={() => void undo()}>
              ↶
            </button>
            <button disabled={!fo.redoLabel || fo.busy} title={fo.redoLabel ? `Redo ${fo.redoLabel} (Cmd-Shift-Z)` : 'Nothing to redo'} onClick={() => void redo()}>
              ↷
            </button>
          </span>
        )}
      </div>
      <div
        className={`tree${ops && dropDir === root ? ' drop-root' : ''}`}
        data-tree-pane={paneId}
        tabIndex={0}
        onKeyDown={onTreeKey}
        onClick={(e) => ops && e.target === e.currentTarget && setSelection(paneId, emptySelection)}
        onContextMenu={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault()
            setMenu({ x: e.clientX, y: e.clientY, targets: [] })
          }
        }}
        onDragOver={(e) => ctx.onDragOver(e, null)}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && clearDrop()}
        onDrop={ctx.onDrop}
        onDragEnd={() => {
          dragging = null
          endFolderDrag()
          clearDrop()
        }}
      >
        {showsUpRow(root, home) && <UpRow onUp={nav.up} onNoDrop={clearDrop} />}
        {app.creating?.parent === root && <NewRow parent={root} depth={0} pane={paneId} flags={flags} />}
        <RootRows entries={top} view={view} ctx={ctx} />
      </div>
      {ops && dropHint && <div className="tree-hint">{dropHint}</div>}
      {menu && createPortal(
        <div className="ctx" ref={menuRef} style={{ left: menu.x, top: menu.y }}>
          {entries.map((m, i) =>
            m === 'sep'
              ? <div key={`sep${i}`} className="ctx-sep" />
              : (
                <button
                  key={m.id}
                  disabled={m.disabled !== null}
                  title={m.disabled ?? undefined}
                  onClick={() => runMenu(m.id, menu.targets)}
                >
                  {m.label}
                </button>
              ),
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
