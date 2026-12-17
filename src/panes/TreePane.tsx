import { useEffect, useState } from 'react'
import { api, type Entry } from '../lib/api'
import { select, toggleExpanded, useApp } from '../lib/store'

function Node({ entry, depth }: { entry: Entry; depth: number }) {
  const app = useApp()
  const open = entry.is_dir && app.expanded.includes(entry.path)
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
  const selected = app.selected === entry.path

  return (
    <>
      <div
        className={`tree-row${selected ? ' selected' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => (entry.is_dir ? toggleExpanded(entry.path) : select(entry.path))}
        title={entry.path}
      >
        <span className="caret">{entry.is_dir ? (open ? '▾' : '▸') : ''}</span>
        <span className={`name${git ? ` git-${git}` : ''}`}>{entry.name}</span>
        {git && <span className={`badge git-${git}`}>{git[0].toUpperCase()}</span>}
        {dirty && <span className="dot" />}
      </div>
      {open && children.map((c) => <Node key={c.path} entry={c} depth={depth + 1} />)}
    </>
  )
}

export function TreePane() {
  const app = useApp()
  const [top, setTop] = useState<Entry[]>([])

  useEffect(() => {
    if (!app.root) return setTop([])
    let live = true
    api
      .listDir(app.root, app.respectIgnore)
      .then((c) => live && setTop(c))
      .catch(() => live && setTop([]))
    return () => {
      live = false
    }
  }, [app.root, app.respectIgnore, app.tick])

  if (!app.root) return <div className="empty">Set a root folder above.</div>
  return (
    <div className="tree">
      {top.map((e) => (
        <Node key={e.path} entry={e} depth={0} />
      ))}
    </div>
  )
}
