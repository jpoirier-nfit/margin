import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { baseName } from './lib/pins'
import { isClaudeTab, restoresScroll, visibleTabs } from './lib/tabs'
import type { Box } from './lib/dockLayout'
import { moveTabToSplit, splitTab, splitZone, zoneBox, type SplitZone } from './lib/tabSplit'
import { holdTextSelection } from './lib/textSelection'
import { usePresence } from './lib/presence'
import { AiMark } from './AiPresence'
import { MiddleName } from './MiddleName'
import { claimFileTab, closeAllTabs, closeFileTab, closeOtherTabs, getApp, openFile, reorderTab, useApp } from './lib/store'

const DRAG_PX = 5

/** Marks the tab of a note that is open in the editor. */
function Pencil() {
  return (
    <svg className="doc-pencil" viewBox="0 0 12 12" width="11" height="11" aria-label="Editing">
      <path d="M1.5 10.5l.7-2.8L8.4 1.5l2.1 2.1-6.2 6.2z M7.2 2.7l2.1 2.1" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" fill="none" />
    </svg>
  )
}

const scrolls = new Map<string, number>()

/** Scales saved scroll positions by `ratio` (in place), for a text size change; `except` is the shown tab, kept live. */
export function scaleScrolls(saved: Map<string, number>, ratio: number, except: string | null) {
  if (!Number.isFinite(ratio) || ratio <= 0) return
  for (const [p, top] of saved) if (p !== except) saved.set(p, top * ratio)
}

/** Scales every other tab's saved position when the text size changes, so switching back lands on the same text. */
export const scaleSavedScrolls = (ratio: number, shown: string | null) => scaleScrolls(scrolls, ratio, shown)

/** Each tab's scroll position for the session; the viewer body reports to it and gets the position back on switching. */
export function useTabScroll(path: string | null) {
  const ref = useRef<HTMLDivElement>(null)
  const settling = useRef(false)
  const { tabs } = useApp()
  const open = tabs.tabs.map((t) => t.path).join('\n')

  useEffect(() => {
    const keep = new Set(open.split('\n'))
    for (const p of scrolls.keys()) if (!keep.has(p)) scrolls.delete(p)
  }, [open])

  useLayoutEffect(() => {
    const body = ref.current
    const target = path ? (scrolls.get(path) ?? 0) : 0
    if (!body || !target || !restoresScroll(getApp(), path)) return
    settling.current = true
    let frames = 0
    let id = requestAnimationFrame(function step() {
      body.scrollTop = target
      if (++frames < 60 && body.scrollHeight - body.clientHeight < target) id = requestAnimationFrame(step)
      else settling.current = false
    })
    return () => {
      cancelAnimationFrame(id)
      settling.current = false
    }
  }, [path])

  return {
    ref,
    onScroll: (e: React.UIEvent<HTMLDivElement>) => {
      if (path && !settling.current) scrolls.set(path, e.currentTarget.scrollTop)
    },
  }
}

/** A click on a tab's x. Option-click closes a tab the AI opened even while the AI is active. */
export function closeFromTabX(path: string, e: { altKey: boolean; stopPropagation: () => void }) {
  e.stopPropagation()
  return closeFileTab(path, e.altKey)
}

interface Menu {
  x: number
  y: number
  path: string
}

/** The preview under its tab strip, in window coordinates: where a dragged tab can split it. */
function previewArea(strip: HTMLElement): Box | null {
  const viewer = strip.closest('.viewer')?.getBoundingClientRect()
  if (!viewer) return null
  const top = strip.getBoundingClientRect().bottom
  return { left: viewer.left, top, width: viewer.width, height: viewer.bottom - top }
}

/** One tab per open file, between the pinned tabs and the viewer. Italic is a preview tab. Hidden tabs are chips in the AI button's menu (`HiddenChips`). */
export function ViewerTabs() {
  const { tabs, pinned, dirtyNotes, tabNotice, editPath } = useApp()
  const { kind } = usePresence()
  const shown = visibleTabs(tabs)
  const [menu, setMenu] = useState<Menu | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const drag = useRef<{ path: string; x: number; y: number; moved: boolean } | null>(null)
  const [drop, setDrop] = useState<{ zone: SplitZone; box: Box } | null>(null)
  const justDragged = useRef(false)

  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu])

  useEffect(() => {
    strip.current?.querySelector('.doc-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [tabs.active])

  const names = shown.map((t) => baseName(t.path))
  const label = (path: string, i: number) => {
    if (names.filter((n) => n === names[i]).length < 2) return names[i]
    const parts = path.split('/')
    return `${parts[parts.length - 2]}/${names[i]}`
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !strip.current) return
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_PX) return
    if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId)
    d.moved = true
    // Under the strip the drag splits the preview; along it, it moves the tab.
    const area = previewArea(strip.current)
    const zone = area && splitZone(e.clientX, e.clientY, area)
    setDrop(zone ? { zone, box: zoneBox(zone, area) } : null)
    if (area && e.clientY > area.top) return
    const over = [...strip.current.children].find((el) => {
      const r = el.getBoundingClientRect()
      return e.clientX >= r.left && e.clientX < r.right
    })
    const target = over instanceof HTMLElement ? over.dataset.path : undefined
    if (target && target !== d.path) reorderTab(d.path, target)
  }
  // A drop on the preview moves the file to a split pane; with Option held it opens there and the tab stays too.
  const endDrag = (dropped: boolean, copy = false) => {
    if (dropped && drag.current?.moved && drop) {
      if (copy) splitTab(drag.current.path, drop.zone)
      else void moveTabToSplit(drag.current.path, drop.zone)
    }
    setDrop(null)
    justDragged.current = drag.current?.moved ?? false
    drag.current = null
    if (justDragged.current) setTimeout(() => (justDragged.current = false), 0)
  }

  return (
    <div className="doc-tabs-wrap">
      <div className="doc-tabs" ref={strip}>
        {shown.map((t, i) => {
          const dirty = dirtyNotes.includes(t.path)
          return (
            <div
              key={t.path}
              data-path={t.path}
              className={`doc-tab${t.path === tabs.active ? ' on' : ''}${t.permanent ? '' : ' preview'}${isClaudeTab(t) ? ' claude' : ''}${t.path === editPath ? ' editing' : ''}`}
              title={isClaudeTab(t) ? `Opened by the AI\n${t.path}` : t.path}
              onPointerDown={(e) => {
                if (e.button !== 0 || (e.target as HTMLElement).closest('.doc-close')) return
                drag.current = { path: t.path, x: e.clientX, y: e.clientY, moved: false }
                holdTextSelection(e.currentTarget.ownerDocument)
              }}
              onPointerMove={onPointerMove}
              onPointerUp={(e) => endDrag(true, e.altKey)}
              onPointerCancel={() => endDrag(false)}
              onClick={() => !justDragged.current && openFile(t.path)}
              onDoubleClick={() => claimFileTab(t.path)}
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => {
                if (e.button !== 1) return
                e.preventDefault()
                closeFileTab(t.path)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenu({ x: e.clientX, y: e.clientY, path: t.path })
              }}
            >
              {pinned.includes(t.path) && (
                <svg className="doc-pin" viewBox="0 0 12 12" width="10" height="10" aria-label="Pinned">
                  <path d="M4 1h4v1l-1 1v3l2 2v1H6.5V11h-1V9H3V8l2-2V3L4 2z" fill="currentColor" />
                </svg>
              )}
              {isClaudeTab(t) && <AiMark />}
              {t.path === editPath && <Pencil />}
              <span className="doc-name"><MiddleName name={label(t.path, i)} /></span>
              {dirty && <span className="doc-dot" title="Unsaved changes" />}
              <button
                className="doc-close"
                title={isClaudeTab(t) && kind === 'active' ? 'Hide while the AI is active (Option-click closes it)' : 'Close'}
                onClick={(e) => closeFromTabX(t.path, e)}
              >
                x
              </button>
            </div>
          )
        })}
      </div>
      {shown.length === 0 && !tabNotice && <span className="doc-hint dim">Double-click a file to keep it open</span>}
      {tabNotice && <span className="doc-notice dim">{tabNotice}</span>}
      {drop && createPortal(<div className="tab-split-zone" style={drop.box} />, document.body)}
      {menu && createPortal(
        <>
          <div className="ctx-backdrop" onClick={() => setMenu(null)} onContextMenu={(e) => (e.preventDefault(), setMenu(null))} />
          <div className="ctx" style={{ left: menu.x, top: menu.y }} onClick={() => setMenu(null)}>
            <button onClick={() => closeFileTab(menu.path)}>Close</button>
            <button onClick={() => closeOtherTabs(menu.path)}>Close others</button>
            <button onClick={closeAllTabs}>Close all</button>
            <button onClick={() => navigator.clipboard.writeText(menu.path)}>Copy path</button>
            <button onClick={() => revealItemInDir(menu.path)}>Reveal</button>
          </div>
        </>,
        document.body,
      )}
    </div>
  )
}
