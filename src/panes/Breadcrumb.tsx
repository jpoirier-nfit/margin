import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { crumbItems, focusStep, upTarget, type CrumbItem } from '../lib/crumbs'

export interface CrumbBarProps {
  items: CrumbItem[]
  canGoUp: boolean
  moreOpen: boolean
  /** Roots the pane at a folder of the path. */
  onGo: (path: string) => void
  onUp: () => void
  onToggleMore: () => void
  onCloseMore: (refocus: boolean) => void
}

/** Why a folder of the path is not a link. */
export const NOT_A_ROOT = 'Margin does not open the disk root, /Volumes, the home folder or a folder above it from here.'

/** Moves focus along the enabled controls marked `attr` inside the element handling the key, for the arrow keys,
 *  Home and End; disabled ones are skipped. */
export function moveFocus(e: KeyboardEvent<HTMLElement>, attr: string, axis: 'row' | 'column'): boolean {
  const controls = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(`[${attr}]`)].filter((c) => !c.disabled)
  const next = focusStep(controls.indexOf(document.activeElement as HTMLButtonElement), e.key, controls.length, axis)
  if (next === null) return false
  e.preventDefault()
  controls[next].focus()
  return true
}

/** The breadcrumb row of a files pane: an up button, then each folder of the root's path. The root itself and the
 *  folders `canClimbTo` refuses are text, not links; the middle folders of a long path sit in the "..." menu. Hook-free. */
export function CrumbBar({ items, canGoUp, moreOpen, onGo, onUp, onToggleMore, onCloseMore }: CrumbBarProps) {
  return (
    <nav className="tree-crumbs" aria-label="Folder path" onKeyDown={(e) => moveFocus(e, 'data-crumb-nav', 'row')}>
      <button type="button" className="crumb-up" data-crumb-nav="" disabled={!canGoUp} onClick={onUp}
        aria-label="Up to the parent folder" title="Up to the parent folder (Cmd-Up)">
        ↑
      </button>
      <ol className="crumb-list">
        {items.map((item, i) => (
          <li key={item.kind === 'more' ? '...' : item.path}>
            {i > 0 && <span className="crumb-sep" aria-hidden="true">›</span>}
            {item.kind === 'more'
              ? (
                <span
                  className="crumb-more-wrap"
                  onBlur={(e) => moreOpen && !e.currentTarget.contains(e.relatedTarget as Node | null) && onCloseMore(false)}
                >
                  <button type="button" className={`crumb-more${moreOpen ? ' on' : ''}`} data-crumb-nav="" onClick={onToggleMore}
                    onMouseDown={(e) => e.preventDefault()}
                    aria-haspopup="menu" aria-expanded={moreOpen} aria-label={`${item.hidden.length} more folders`}
                    title={item.hidden.map((c) => c.label).join(' / ')}>
                    …
                  </button>
                  {moreOpen && (
                    <div
                      className="crumb-menu"
                      role="menu"
                      aria-label="More folders"
                      onMouseDown={(e) => e.preventDefault()}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          onCloseMore(true)
                        } else moveFocus(e, 'data-crumb-menu', 'column')
                      }}
                    >
                      {item.hidden.map((c) => (
                        <button type="button" key={c.path} role="menuitem" data-crumb-menu="" disabled={!c.link}
                          title={c.link ? c.path : `${c.path}: ${NOT_A_ROOT}`} onClick={() => c.link && onGo(c.path)}>
                          {c.label}
                        </button>
                      ))}
                    </div>
                  )}
                </span>
              )
              : item.current
                ? <span className="crumb current" aria-current="location" title={item.path}>{item.label}</span>
                : item.link
                  ? <button type="button" className="crumb" data-crumb-nav="" title={item.path} onClick={() => onGo(item.path)}>{item.label}</button>
                  : <span className="crumb" title={`${item.path}: ${NOT_A_ROOT}`}>{item.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  )
}

/** The menu is open only for the root it was opened on, so a change of root closes it. */
export const menuOpen = (openFor: string | null, root: string) => openFor === root

/** Closes the menu; with `refocus` (Esc), focus goes back to the "..." button. */
export const menuCloser = (close: () => void, moreButton: () => HTMLElement | null | undefined) => (refocus: boolean) => {
  close()
  if (refocus) moreButton()?.focus()
}

/** The breadcrumb of the files pane rooted at `root`, with `~` for `home`. */
export function Breadcrumb({ root, home, onGo, onUp }: { root: string; home: string | null; onGo: (path: string) => void; onUp: () => void }) {
  const [openFor, setOpenFor] = useState<string | null>(null)
  const moreOpen = menuOpen(openFor, root)
  const ref = useRef<HTMLDivElement>(null)

  // An opened menu takes focus, so the keys work in it and focus leaving it closes it.
  useEffect(() => {
    if (moreOpen) ref.current?.querySelector<HTMLElement>('[data-crumb-menu]:not(:disabled)')?.focus()
  }, [moreOpen])

  return (
    <div ref={ref}>
      <CrumbBar
        items={crumbItems(root, home)}
        canGoUp={upTarget(root, home) !== null}
        moreOpen={moreOpen}
        onGo={(path) => {
          setOpenFor(null)
          onGo(path)
        }}
        onUp={onUp}
        onToggleMore={() => setOpenFor(moreOpen ? null : root)}
        onCloseMore={menuCloser(() => setOpenFor(null), () => ref.current?.querySelector<HTMLElement>('.crumb-more'))}
      />
    </div>
  )
}
