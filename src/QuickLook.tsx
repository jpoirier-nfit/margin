import { useEffect, useMemo, useState } from 'react'
import { Body } from './panes/ViewerPane'
import { useFileRev } from './lib/fileRev'
import { baseName } from './lib/pins'
import { isTextEntry } from './lib/keys'
import { useApp } from './lib/store'

/** Space toggles a large preview of the selected file; Escape, Space or a backdrop click closes it. */
export function QuickLook() {
  const { selected, tick, changed } = useApp()
  const [open, setOpen] = useState(false)
  const rev = useFileRev(open ? selected : null, tick, changed)
  const opened = useMemo(() => Date.now(), [open, selected])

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
      <div className="quicklook" role="dialog" aria-modal="true" aria-label="Quick look" onClick={(e) => e.stopPropagation()}>
        <div className="quicklook-head">
          <strong>{baseName(selected)}</strong>
          <span className="dim ellipsis">{selected}</span>
        </div>
        <div className="quicklook-body">
          <Body path={selected} rev={rev} opened={opened} />
        </div>
      </div>
    </div>
  )
}
