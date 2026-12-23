import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { baseName } from './lib/pins'
import { isClaudeTab, restoresScroll, visibleTabs } from './lib/tabs'
import { usePresence } from './lib/presence'
import { AiMark } from './AiPresence'
import { claimFileTab, closeAllTabs, closeFileTab, closeOtherTabs, getApp, openFile, pin, reorderTab, unpin, useApp } from './lib/store'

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

/** The entries of a tab's right-click menu. A pinned file's tab cannot be closed, so it has "Unpin" in place of
 *  "Close": unpinning keeps the tab open and gives it back its X. An unpinned tab has "Close" and "Pin". */
export function tabMenuItems(path: string, pinned: readonly string[]): { label: string; run: () => unknown }[] {
  const isPinned = pinned.includes(path)
  return [
    ...(isPinned
      ? [{ label: 'Unpin', run: () => unpin(path) }]
      : [{ label: 'Close', run: () => closeFileTab(path) }, { label: 'Pin', run: () => pin(path) }]),
    { label: 'Close others', run: () => closeOtherTabs(path) },
    { label: 'Close all', run: () => closeAllTabs() },
    { label: 'Copy path', run: () => navigator.clipboard.writeText(path) },
    { label: 'Reveal', run: () => revealItemInDir(path) },
  ]
}

interface Menu {
  x: number
  y: number
  path: string
}

/** One tab per open file, above the viewer; a pinned file's tab shows the pin and has no X, and is dimmed when its file
 *  is missing. Italic is a preview tab. Hidden tabs are chips in `AiHiddenStrip`. */
export function ViewerTabs() {
  const { tabs, pinned, dirtyNotes, tabNotice, editPath, missingFiles } = useApp()
  const { kind } = usePresence()
  const shown = visibleTabs(tabs)
  const [menu, setMenu] = useState<Menu | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const drag = useRef<{ path: string; x: number; moved: boolean } | null>(null)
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
    if (!d.moved && Math.abs(e.clientX - d.x) < DRAG_PX) return
    if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId)
    d.moved = true
    const over = [...strip.current.children].find((el) => {
      const r = el.getBoundingClientRect()
      return e.clientX >= r.left && e.clientX < r.right
    })
    const target = over instanceof HTMLElement ? over.dataset.path : undefined
    if (target && target !== d.path) reorderTab(d.path, target)
  }
  const endDrag = () => {
    justDragged.current = drag.current?.moved ?? false
    drag.current = null
    if (justDragged.current) setTimeout(() => (justDragged.current = false), 0)
  }

  return (
    <div className="doc-tabs-wrap">
      <div className="doc-tabs" ref={strip}>
        {shown.map((t, i) => {
          const dirty = dirtyNotes.includes(t.path)
          const isPinned = pinned.includes(t.path)
          const missing = missingFiles.includes(t.path)
          return (
            <div
              key={t.path}
              data-path={t.path}
              className={`doc-tab${t.path === tabs.active ? ' on' : ''}${t.permanent ? '' : ' preview'}${isClaudeTab(t) ? ' claude' : ''}${t.path === editPath ? ' editing' : ''}${missing ? ' missing' : ''}`}
              title={`${isClaudeTab(t) ? `Opened by the AI\n${t.path}` : t.path}${missing ? '\nFile not found' : ''}`}
              onPointerDown={(e) => {
                if (e.button === 0 && !(e.target as HTMLElement).closest('.doc-close')) drag.current = { path: t.path, x: e.clientX, moved: false }
              }}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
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
              {isPinned && (
                <svg className="doc-pin" viewBox="0 0 12 12" width="10" height="10" aria-label="Pinned">
                  <path d="M4 1h4v1l-1 1v3l2 2v1H6.5V11h-1V9H3V8l2-2V3L4 2z" fill="currentColor" />
                </svg>
              )}
              {isClaudeTab(t) && <AiMark />}
              {t.path === editPath && <Pencil />}
              <span className="doc-name">{label(t.path, i)}</span>
              {dirty && <span className="doc-dot" title="Unsaved changes" />}
              {!isPinned && (
                <button
                  className="doc-close"
                  title={isClaudeTab(t) && kind === 'active' ? 'Hide while the AI is active (Option-click closes it)' : 'Close'}
                  onClick={(e) => closeFromTabX(t.path, e)}
                >
                  x
                </button>
              )}
            </div>
          )
        })}
      </div>
      {shown.length === 0 && !tabNotice && <span className="doc-hint dim">Double-click a file to keep it open</span>}
      {tabNotice && <span className="doc-notice dim">{tabNotice}</span>}
      {menu && createPortal(
        <>
          <div className="ctx-backdrop" onClick={() => setMenu(null)} onContextMenu={(e) => (e.preventDefault(), setMenu(null))} />
          <div className="ctx" style={{ left: menu.x, top: menu.y }} onClick={() => setMenu(null)}>
            {tabMenuItems(menu.path, pinned).map((item) => (
              <button key={item.label} onClick={() => void item.run()}>{item.label}</button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </div>
  )
}
