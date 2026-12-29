import { useState, type KeyboardEvent } from 'react'
import { BIND_IDS, BIND_NAMES, bindLabel, bindOf, DEFAULT_KEYBINDS, type BindId, type KeyBind } from './lib/keys'
import { matchAll, type Match } from './lib/settingsSearch'
import { setKeybind, useSettings } from './lib/settingsStore'

/** The Keybinds section of Settings: click a key, press the new one. A key already taken is refused with a line saying
 *  by what. Escape, or leaving the button, stops waiting. */
export function KeybindsSection({ match = matchAll }: { match?: Match } = {}) {
  const { keybinds } = useSettings()
  const [waiting, setWaiting] = useState<BindId | null>(null)
  const [refused, setRefused] = useState<string | null>(null)

  const change = (id: BindId, bind: KeyBind) => {
    setRefused(setKeybind(id, bind))
    setWaiting(null)
  }
  // The press goes no further: it must not also close Settings or run what the key does now.
  const onKey = (id: BindId) => (e: KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat) return
    if (e.key === 'Escape') return setWaiting(null)
    const bind = bindOf(e)
    if (bind) change(id, bind)
  }

  const ids = BIND_IDS.filter((id) => match(`Keybinds keyboard shortcut ${BIND_NAMES[id]} ${bindLabel(keybinds[id])}`))
  if (ids.length === 0) return null
  return (
    <section>
      <div className="settings-title">Keybinds</div>
      {ids.map((id) => {
        const label = bindLabel(keybinds[id])
        return (
          <div key={id} className="settings-row keybind">
            <span>{BIND_NAMES[id]}</span>
            <button
              className={waiting === id ? 'on' : undefined}
              aria-label={`${BIND_NAMES[id]}: ${waiting === id ? 'press a key' : label}`}
              title="Click, then press the new key"
              onClick={(e) => {
                e.currentTarget.focus() // WebKit does not focus a clicked button.
                setRefused(null)
                setWaiting(id)
              }}
              onBlur={() => setWaiting(null)}
              onKeyDown={waiting === id ? onKey(id) : undefined}
            >
              {waiting === id ? 'Press a key...' : label}
            </button>
            {label !== bindLabel(DEFAULT_KEYBINDS[id]) && (
              <button aria-label={`Reset ${BIND_NAMES[id]}`} title={`Back to ${bindLabel(DEFAULT_KEYBINDS[id])}`} onClick={() => change(id, DEFAULT_KEYBINDS[id])}>
                Reset
              </button>
            )}
          </div>
        )
      })}
      {refused && <div className="settings-help bookmark-problem" role="alert">{refused}</div>}
    </section>
  )
}
