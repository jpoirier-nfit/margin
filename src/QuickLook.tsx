import { useEffect, useMemo, useState } from 'react'
import { Body } from './panes/ViewerPane'
import { useFileRev } from './lib/fileRev'
import { baseName } from './lib/pins'
import { isBind, isTextEntry } from './lib/keys'
import { getSettings } from './lib/settingsStore'
import { useApp } from './lib/store'

/** Whether `e` opens (true) or closes (false) Quick Look; null when it does neither. */
export function quickLookKey(e: KeyboardEvent, open: boolean, selected: string | null): boolean | null {
  if (e.repeat || isTextEntry(e.target)) return null
  if (e.key === 'Escape' && open && !e.metaKey && !e.ctrlKey && !e.altKey) return false
  return isBind(e, getSettings().keybinds.quickLook) && (open || selected) ? !open : null
}

/** The Quick Look key toggles a large preview of the selected file; Escape or a backdrop click closes it too. */
export function QuickLook() {
  const { selected, tick, changed } = useApp()
  const [open, setOpen] = useState(false)
  const rev = useFileRev(open ? selected : null, tick, changed)
  const opened = useMemo(() => Date.now(), [open, selected])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const next = quickLookKey(e, open, selected)
      if (next === null) return
      if (e.key !== 'Escape') e.preventDefault()
      setOpen(next)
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
