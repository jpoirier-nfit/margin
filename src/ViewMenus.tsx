import type { IDockviewHeaderActionsProps } from 'dockview-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { openViews } from './lib/dock'
import { choose, closedNav, followRow, itemAt, itemsOf, menuKey, openNav, openSub, removeAt, type MenuEntry, type MenuItem, type MenuNav, type MenuOutcome } from './lib/menuNav'
import { setRoot, useApp } from './lib/store'
import { homeForm } from './lib/treePanes'
import { handleViewKey, keyContextOf, optionsMenu, stripMenu } from './lib/viewMenus'
import { useHidden } from './lib/hiddenStore'
import { useSettings } from './lib/settingsStore'

const navKey = (path: number[]) => path.join('.')

/** One row of a menu: a menu item, or a checkbox item for a toggle. */
function Row({ it, path, nav, onChoose, onRemove, onHover }: {
  it: MenuItem
  path: number[]
  nav: MenuNav
  onChoose: (path: number[], alt: boolean) => void
  onRemove: (path: number[]) => void
  onHover: (path: number[]) => void
}) {
  const focused = path.length === 1 ? nav.sub === null && nav.index === path[0] : nav.sub === path[0] && nav.subIndex === path[1]
  const toggle = it.checked !== undefined
  const button = (
    <button
      type="button"
      role={toggle ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={toggle ? it.checked : undefined}
      aria-haspopup={it.sub ? 'menu' : undefined}
      aria-expanded={it.sub ? nav.sub === path[0] : undefined}
      aria-disabled={it.disabled || undefined}
      tabIndex={focused ? 0 : -1}
      data-nav={navKey(path)}
      title={it.title}
      className={`${it.current ? 'current' : ''}${focused ? ' focus' : ''}`.trim() || undefined}
      onClick={(e) => onChoose(path, e.altKey)}
      onMouseEnter={() => onHover(path)}
    >
      <span className="menu-check">{it.checked ? '\u2713' : ''}</span>
      <span className="menu-label">{it.label}</span>
      {it.tag && <span className="menu-tag">{it.tag}</span>}
      {it.hint && <kbd className="menu-hint">{it.hint}</kbd>}
      {it.sub && <span className="menu-caret" aria-hidden="true">{'\u203A'}</span>}
    </button>
  )
  if (!it.onRemove) return button
  return (
    <div className={`menu-row${it.current ? ' current' : ''}`} role="none">
      {button}
      <button type="button" className="menu-x" tabIndex={-1} aria-label={it.removeLabel} title={it.removeLabel} onClick={() => onRemove(path)}>
        x
      </button>
    </div>
  )
}

/** The rows of one menu level; headings, notes and separators are not focusable. */
function Rows({ entries, nav, prefix, label, onChoose, onRemove, onHover }: {
  entries: MenuEntry[]
  nav: MenuNav
  prefix: number[]
  label: string
  onChoose: (path: number[], alt: boolean) => void
  onRemove: (path: number[]) => void
  onHover: (path: number[]) => void
}) {
  let n = -1
  const id = useId()
  const notes = entries.flatMap((e, k) => (e.kind === 'note' ? [`${id}n${k}`] : []))
  // A menu may hold only items, groups and separators: headings and notes are hidden from screen readers, and the
  // notes describe the menu instead.
  return (
    <div
      role="menu"
      aria-label={label}
      aria-describedby={notes.length ? notes.join(' ') : undefined}
      className={prefix.length ? 'menu-list view-menu view-submenu' : undefined}
    >
      {entries.map((e, k) => {
        if (e.kind === 'sep') return <div key={`sep${k}`} role="separator" className="menu-sep" />
        if (e.kind === 'heading') return <div key={`h${k}`} role="none" aria-hidden="true" className="menu-heading">{e.text}</div>
        if (e.kind === 'note') return <div key={`n${k}`} id={`${id}n${k}`} role="none" aria-hidden="true" className="menu-note">{e.text}</div>
        n++
        const path = [...prefix, n]
        const open = prefix.length === 0 && e.sub && nav.sub === n
        return (
          <div key={e.id} className={e.sub ? 'menu-sub-wrap' : undefined} role="none">
            <Row it={e} path={path} nav={nav} onChoose={onChoose} onRemove={onRemove} onHover={onHover} />
            {open && (
              <Rows entries={e.sub!} nav={nav} prefix={[n]} label={e.label} onChoose={onChoose} onRemove={onRemove} onHover={onHover} />
            )}
          </div>
        )
      })}
    </div>
  )
}

/** An open menu's panel, without the button: rendered by `DropMenu`, and on its own for markup tests. */
export function MenuPanel({ entries, nav, label, onChoose = () => undefined, onRemove = () => undefined, onHover = () => undefined }: {
  entries: MenuEntry[]
  nav: MenuNav
  label: string
  onChoose?: (path: number[], alt: boolean) => void
  onRemove?: (path: number[]) => void
  onHover?: (path: number[]) => void
}) {
  return <Rows entries={entries} nav={nav} prefix={[]} label={label} onChoose={onChoose} onRemove={onRemove} onHover={onHover} />
}

const MARGIN = 4
type Anchor = { left: number; top: number }

/**
 * Where a menu whose box is `box` moves to stay inside a `view`-sized window, null on each side where it fits. A
 * `fixed` menu gets window coordinates; any other gets a left offset from where it sits, and is never moved up.
 */
export function clampToWindow(
  box: Pick<DOMRect, 'right' | 'bottom' | 'width' | 'height'>,
  view: { width: number; height: number },
  fixed: boolean,
): { left: number | null; top: number | null } {
  const wide = box.right > view.width - MARGIN
  if (!fixed) return { left: wide ? view.width - MARGIN - box.right : null, top: null }
  return {
    left: wide ? Math.max(MARGIN, view.width - box.width - MARGIN) : null,
    top: box.bottom > view.height - MARGIN ? Math.max(MARGIN, view.height - box.height - MARGIN) : null,
  }
}

/** True when a submenu reaching `right` must open to the left instead. */
export const submenuFlips = (right: number, viewWidth: number) => right > viewWidth - MARGIN

/** Puts an open menu at `anchor` (or where its CSS places it) and moves it back inside the window, and opens its
 *  submenu to the left when there is no room on the right. */
function keepInWindow(el: HTMLElement, anchor: Anchor | null) {
  if (anchor) {
    el.style.left = `${anchor.left}px`
    el.style.top = `${anchor.top}px`
  } else el.style.left = ''
  const at = clampToWindow(el.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, anchor !== null)
  if (at.left !== null) el.style.left = `${at.left}px`
  if (at.top !== null) el.style.top = `${at.top}px`
  const sub = el.querySelector<HTMLElement>('.view-submenu')
  if (!sub) return
  sub.classList.remove('flip')
  if (submenuFlips(sub.getBoundingClientRect().right, window.innerWidth)) sub.classList.add('flip')
}

/**
 * A button that opens a menu. Arrow keys move, Right and Left enter and leave a submenu, Enter or Space chooses,
 * Esc closes and puts focus back on the button. `portal` draws the menu on the page body, for buttons inside a pane
 * header whose box would clip it.
 */
export function DropMenu({ label, ariaLabel, title, className, entries, portal = false }: {
  label: string
  ariaLabel: string
  title: string
  className?: string
  entries: MenuEntry[]
  portal?: boolean
}) {
  const [nav, setNav] = useState<MenuNav>(closedNav)
  const [at, setAt] = useState<Anchor | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const focusedRow = useRef<string | undefined>(undefined)

  const apply = (out: MenuOutcome) => {
    setNav(out.nav)
    if (out.run) itemAt(entries, out.run)?.onSelect?.({ alt: false })
    if (out.remove) itemAt(entries, out.remove)?.onRemove?.()
    if (out.focusButton) buttonRef.current?.focus()
  }
  const anchor = (): Anchor | null => {
    const r = buttonRef.current?.getBoundingClientRect()
    return r ? { left: r.left, top: r.bottom + 4 } : null
  }
  const show = () => {
    setAt(anchor())
    setNav(openNav(entries))
  }

  // Focus follows the highlighted item; the menu and its submenu stay inside the window.
  useLayoutEffect(() => {
    focusedRow.current = itemsOf(entries)[nav.index]?.id
    const el = panelRef.current
    if (!nav.open || !el) return
    keepInWindow(el, portal ? at : null)
    const path = nav.sub === null ? [nav.index] : [nav.sub, nav.subIndex]
    if (path.some((i) => i < 0)) return void el.focus()
    el.querySelector<HTMLElement>(`[data-nav="${navKey(path)}"]`)?.focus()
  }, [nav, portal, at])

  // Rows that come or go while the menu is open (a file starts waiting) do not move the focus to another row.
  useLayoutEffect(() => {
    const next = followRow(nav, entries, focusedRow.current)
    if (next !== nav) setNav(next)
  }, [entries])

  // A resized window places the open menu again, under its button.
  useEffect(() => {
    if (!nav.open) return
    const onResize = () => panelRef.current && keepInWindow(panelRef.current, portal ? anchor() : null)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [nav.open, portal])

  // A click anywhere outside closes the menu.
  useEffect(() => {
    if (!nav.open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!panelRef.current?.contains(t) && !buttonRef.current?.contains(t)) setNav(closedNav)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [nav.open])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const out = menuKey(nav, entries, e.key)
    if (!out) return
    if (e.key !== 'Tab') e.preventDefault()
    e.stopPropagation()
    apply(out)
  }
  const onChoose = (path: number[], alt: boolean) => {
    const out = choose(nav, entries, path)
    setNav(out.nav)
    if (out.run) itemAt(entries, out.run)?.onSelect?.({ alt })
    if (out.focusButton) buttonRef.current?.focus()
  }
  const onHover = (path: number[]) => {
    if (path.length > 1) return setNav((n) => ({ ...n, sub: path[0], subIndex: path[1] }))
    const it = itemsOf(entries)[path[0]]
    setNav((n) => (it?.sub && !it.disabled ? openSub(n, entries, path[0]) : { ...n, index: path[0], sub: null, subIndex: -1 }))
  }

  const panel = nav.open && (
    <div
      ref={panelRef}
      className="menu-list view-menu"
      tabIndex={-1}
      style={portal && at ? { position: 'fixed', left: at.left, top: at.top } : undefined}
      onKeyDown={onKeyDown}
    >
      <MenuPanel entries={entries} nav={nav} label={ariaLabel} onChoose={onChoose} onRemove={(p) => apply(removeAt(nav, entries, p))} onHover={onHover} />
    </div>
  )
  return (
    <span className={`shortcuts-wrap${className ? ` ${className}` : ''}`}>
      <button
        ref={buttonRef}
        type="button"
        className={nav.open ? 'on' : undefined}
        aria-haspopup="menu"
        aria-expanded={nav.open}
        aria-label={ariaLabel}
        title={title}
        onClick={() => (nav.open ? setNav(closedNav) : show())}
        onKeyDown={(e) => {
          if (nav.open || (e.key !== 'ArrowDown' && e.key !== 'Enter' && e.key !== ' ')) return
          e.preventDefault()
          show()
        }}
      >
        {label}
      </button>
      {panel && (portal ? createPortal(panel, document.body) : panel)}
    </span>
  )
}

/** The toolbar's root box, in `~` form, and the "..." options menu beside it. Enter re-roots the active view. */
export function RootBar({ onShowHidden }: { onShowHidden: () => void }) {
  const app = useApp()
  const { showInTree } = useHidden()
  const shown = homeForm(app.root ?? '', app.home)
  const [input, setInput] = useState(shown)
  useEffect(() => setInput(shown), [shown])
  return (
    <form
      className="rootbar"
      onSubmit={(e) => {
        e.preventDefault()
        void setRoot(input)
      }}
    >
      <input
        value={input}
        aria-label="Root folder of this view"
        title={app.root ?? undefined}
        onChange={(e) => setInput(e.target.value)}
        placeholder="Root folder, e.g. ~/dev/project (Enter to set)"
        spellCheck={false}
      />
      <DropMenu
        label={'\u2026'}
        ariaLabel="Files options"
        title="Browse, recent roots and filters"
        entries={optionsMenu(app, openViews().map((v) => v.root), onShowHidden, showInTree)}
      />
    </form>
  )
}

/** The "+" at the end of a tab strip whose shown tab is a files view; what it opens lands in that strip. */
export function FilesStripActions({ group, containerApi }: IDockviewHeaderActionsProps) {
  const app = useApp()
  const { fileOps } = useSettings()
  const [, force] = useState(0)
  useEffect(() => {
    const redraw = () => force((n) => n + 1)
    const sub = containerApi.onDidLayoutChange(redraw)
    return () => sub.dispose()
  }, [containerApi])
  const entries = stripMenu(app, group, fileOps)
  if (!entries) return null
  return (
    <DropMenu
      label="+"
      ariaLabel="New files view"
      title="New view here, open a folder, recent roots"
      className="strip-plus"
      entries={entries}
      portal
    />
  )
}

/** Cmd-T and Cmd-O, outside text fields, the note editor and dialogs. */
export function useViewShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => void handleViewKey(e, keyContextOf(e.target, document.activeElement, document))
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
