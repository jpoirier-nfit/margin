import { useEffect, useState } from 'react'
import { Body } from './panes/ViewerPane'
import { baseName } from './lib/pins'
import { useApp } from './lib/store'

const isTextEntry = (t: EventTarget | null) =>
  t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)

/** Space toggles a large preview of the selected file; Escape, Space or a backdrop click closes it. */
export function QuickLook() {
  const { selected } = useApp()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTextEntry(e.target)) return
      if (e.key === 'Escape' && open) setOpen(false)
      else if (e.key === ' ' && (open || selected)) {
        e.preventDefault()
        setOpen(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, selected])

  if (!open || !selected) return null
  return (
    <div className="quicklook-backdrop" onClick={() => setOpen(false)}>
      <div className="quicklook" onClick={(e) => e.stopPropagation()}>
        <div className="quicklook-head">
          <strong>{baseName(selected)}</strong>
          <span className="dim ellipsis">{selected}</span>
        </div>
        <div className="quicklook-body">
          <Body path={selected} rev={0} />
        </div>
      </div>
    </div>
  )
}
