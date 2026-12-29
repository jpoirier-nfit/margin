import { useEffect, useState } from 'react'
import { BIND_IDS, BIND_NAMES, bindLabel, bindOf, DEFAULT_KEYBINDS, type BindId, type KeyBind } from './lib/keys'
import { setKeybind, useSettings } from './lib/settingsStore'
import type { SettingGroup } from './SettingRows'

const HELP: Record<BindId, string> = {
  clearMarks: 'Marks the changes shown in a file as seen',
  quickLook: 'Opens a large preview of the selected file',
}

/** The keys in Settings: Change, then press the new one. A key already taken is refused with a line saying by what.
 *  Cancel, Escape or a click elsewhere keeps the old key. */
export function useKeybindGroup(): SettingGroup {
  const { keybinds } = useSettings()
  const [waiting, setWaiting] = useState<BindId | null>(null)
  const [refused, setRefused] = useState<{ id: BindId; why: string } | null>(null)

  const change = (id: BindId, bind: KeyBind) => {
    const why = setKeybind(id, bind)
    setRefused(why ? { id, why } : null)
    setWaiting(null)
  }

  // Wherever focus is, the press goes no further: it must not type, close Settings or run what the key does now.
  useEffect(() => {
    if (!waiting) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.repeat) return
      if (e.key === 'Escape') return setWaiting(null)
      const bind = bindOf(e)
      if (bind) change(waiting, bind)
    }
    // Not for the row's own buttons: Cancel would turn back into Change before its click arrives.
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Element && e.target.closest('.keybind'))) setWaiting(null)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mousedown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mousedown', onDown, true)
    }
  }, [waiting])

  return {
    title: 'Keybinds',
    rows: BIND_IDS.map((id) => {
      const name = BIND_NAMES[id]
      const label = bindLabel(keybinds[id])
      const standard = bindLabel(DEFAULT_KEYBINDS[id])
      const wait = () => {
        setRefused(null)
        setWaiting(id)
      }
      return {
        id: `key-${id}`,
        name,
        help: HELP[id],
        words: `keyboard shortcut key ${label}`,
        problem: refused?.id === id ? refused.why : null,
        run: wait,
        control: (
          <span className="setting-control keybind">
            {waiting === id ? (
              <>
                <span className="keybox on" role="status">Press a key</span>
                <button aria-label={`Cancel changing ${name}`} onClick={() => setWaiting(null)}>Cancel</button>
              </>
            ) : (
              <>
                <kbd className="keybox">{label}</kbd>
                {label !== standard && (
                  <button aria-label={`Reset ${name}`} title={`Back to ${standard}`} onClick={() => change(id, DEFAULT_KEYBINDS[id])}>Reset</button>
                )}
                <button aria-label={`Change ${name}`} onClick={wait}>Change</button>
              </>
            )}
          </span>
        ),
      }
    }),
  }
}
