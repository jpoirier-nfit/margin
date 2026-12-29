import { useEffect, useState } from 'react'
import { api } from './lib/api'
import { baseName } from './lib/pins'
import { openFile, unpin, useApp } from './lib/store'
import { MiddleName } from './MiddleName'

/** One tab per pinned file, above the preview. Files that no longer exist are dimmed. */
export function PinBar() {
  const { pinned, selected, tick } = useApp()
  const [missing, setMissing] = useState<Set<string>>(new Set())
  const key = pinned.join('\n')

  useEffect(() => {
    let live = true
    Promise.all(pinned.map((p) => api.stat(p).then(() => null, () => p))).then((gone) => {
      if (live) setMissing(new Set(gone.filter((p): p is string => p !== null)))
    })
    return () => {
      live = false
    }
  }, [key, tick]) // eslint-disable-line react-hooks/exhaustive-deps

  if (pinned.length === 0) return null
  return (
    <div className="pinbar">
      {pinned.map((p, i) => (
        <div
          key={p}
          className={`pin-tab${p === selected ? ' on' : ''}${missing.has(p) ? ' missing' : ''}`}
          title={missing.has(p) ? `${p} (missing)` : p}
          onClick={() => openFile(p, true)}
        >
          {i < 9 && <span className="pin-num">{i + 1}</span>}
          <span className="pin-name"><MiddleName name={baseName(p)} /></span>
          <button
            className="pin-close"
            title="Unpin"
            onClick={(e) => {
              e.stopPropagation()
              unpin(p)
            }}
          >
            x
          </button>
        </div>
      ))}
    </div>
  )
}
