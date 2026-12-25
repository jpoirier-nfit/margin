import { useEffect, useRef, useState, type RefObject } from 'react'
import { createFinder, type FindState } from '../lib/findText'
import { isTextEntry } from '../lib/keys'

type Key = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'target'>

/** Cmd-F in the preview. Left alone in a text field, except the find box itself, where it selects the query again. */
export function isFindKey(e: Key): boolean {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return false
  return !isTextEntry(e.target) || (e.target as HTMLElement).closest('.find-bar') !== null
}

/** What a key does in the find box; Enter that ends an input method's composition is not a step. */
export function findBoxKey(e: { key: string; shiftKey: boolean; isComposing: boolean }): 'next' | 'previous' | 'close' | null {
  if (e.isComposing) return null
  if (e.key === 'Enter') return e.shiftKey ? 'previous' : 'next'
  return e.key === 'Escape' ? 'close' : null
}

export function findLabel(query: string, s: FindState): string {
  if (!s.supported) return 'Find is not available in this view'
  if (!query) return ''
  return s.count ? `${s.current + 1} of ${s.count}` : 'No matches'
}

/** The find box over the preview `body`; it searches only the file shown there. A new `focus` number selects the query. */
export function FindBar({ body, focus, onClose }: { body: RefObject<HTMLElement | null>; focus: number; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [state, setState] = useState<FindState>({ supported: true, count: 0, current: -1 })
  const input = useRef<HTMLInputElement>(null)
  const finder = useRef<ReturnType<typeof createFinder> | null>(null)

  useEffect(() => {
    const el = body.current
    if (!el) return
    const f = createFinder(el, setState)
    finder.current = f
    f.refresh()
    // The file was loaded or changed on disk, or the view switched between Rendered and Source.
    const watch = new MutationObserver(f.refresh)
    watch.observe(el, { childList: true, subtree: true, characterData: true })
    return () => {
      watch.disconnect()
      f.clear()
    }
  }, [body])

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focus])

  const none = state.count === 0
  return (
    <div className="find-anchor">
      <div className="find-bar" role="search" aria-label="Find in this file">
        <input
          ref={input}
          value={query}
          placeholder="Find in this file"
          aria-label="Find in this file"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            finder.current?.search(e.target.value)
          }}
          onKeyDown={(e) => {
            const act = findBoxKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing })
            if (!act) return
            e.preventDefault()
            if (act === 'close') onClose()
            else finder.current?.step(act === 'next' ? 1 : -1)
          }}
        />
        <span className="dim" aria-live="polite">{findLabel(query, state)}</span>
        <button title="Previous match (Shift-Enter)" aria-label="Previous match" disabled={none} onClick={() => finder.current?.step(-1)}>↑</button>
        <button title="Next match (Enter)" aria-label="Next match" disabled={none} onClick={() => finder.current?.step(1)}>↓</button>
        <button title="Close (Esc)" aria-label="Close find" onClick={onClose}>×</button>
      </div>
    </div>
  )
}
