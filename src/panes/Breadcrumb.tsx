import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { crumbItems, focusStep, parentDir, type CrumbItem } from '../lib/crumbs'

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

/** Moves focus along the controls marked `attr` inside the element handling the key, for the arrow keys, Home and End. */
function moveFocus(e: KeyboardEvent<HTMLElement>, attr: string, axis: 'row' | 'column'): boolean {
  const controls = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(`[${attr}]:not(:disabled)`)]
  const next = focusStep(controls.indexOf(document.activeElement as HTMLButtonElement), e.key, controls.length, axis)
  if (next === null) return false
  e.preventDefault()
  controls[next].focus()
  return true
}

/** The breadcrumb row of a files pane: an up button, then each folder of the root's path. The last folder is the
 *  root itself and is not a link; the middle folders of a long path sit in the "..." menu. Hook-free. */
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
                        <button type="button" key={c.path} role="menuitem" data-crumb-menu="" title={c.path} onClick={() => onGo(c.path)}>
                          {c.label}
                        </button>
                      ))}
                    </div>
                  )}
                </span>
              )
              : item.current
                ? <span className="crumb current" aria-current="location" title={item.path}>{item.label}</span>
                : <button type="button" className="crumb" data-crumb-nav="" title={item.path} onClick={() => onGo(item.path)}>{item.label}</button>}
          </li>
        ))}
      </ol>
    </nav>
  )
}

/** The breadcrumb of the files pane rooted at `root`, with `~` for `home`. */
export function Breadcrumb({ root, home, onGo, onUp }: { root: string; home: string | null; onGo: (path: string) => void; onUp: () => void }) {
  const [moreOpen, setMoreOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => setMoreOpen(false), [root])
  // An opened menu takes focus, so the keys work in it and focus leaving it closes it.
  useEffect(() => {
    if (moreOpen) ref.current?.querySelector<HTMLElement>('[data-crumb-menu]')?.focus()
  }, [moreOpen])

  return (
    <div ref={ref}>
      <CrumbBar
        items={crumbItems(root, home)}
        canGoUp={parentDir(root) !== null}
        moreOpen={moreOpen}
        onGo={(path) => {
          setMoreOpen(false)
          onGo(path)
        }}
        onUp={onUp}
        onToggleMore={() => setMoreOpen(!moreOpen)}
        onCloseMore={(refocus) => {
          setMoreOpen(false)
          if (refocus) ref.current?.querySelector<HTMLElement>('.crumb-more')?.focus()
        }}
      />
    </div>
  )
}
