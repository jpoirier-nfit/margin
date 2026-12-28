import { useEffect, useMemo, useState, type RefObject } from 'react'
import type { LookChanges } from '../lib/lastLook'
import { useMarkedLine } from '../lib/lineMarker'
import { renderedLineBox } from '../lib/lineMarkerDom'

const countLines = (text: string) => text.split('\n').length

/** The clicked line's marker in a source view. Its own component, so moving it never re-renders the text, which would
 *  drop the owner's selection. Every line is one row of 1.5em below 8px of padding (`.code` in styles.css). */
export function SourceLineMark({ path, lines }: { path: string; lines: number }) {
  const line = useMarkedLine(path, lines)
  return line === null ? null : <div className="line-mark" style={{ top: `calc(8px + ${line - 1} * 1.5em)`, left: 0, height: '1.5em' }} aria-hidden="true" />
}

/** The lines of a source view that changed since the owner last looked, and where lines were removed. */
export function SinceMarks({ since }: { since: LookChanges }) {
  return (
    <>
      {since.ranges.map((r) => (
        <div key={r.start} className="since-mark" style={{ top: `calc(8px + ${r.start - 1} * 1.5em)`, height: `calc(${r.end - r.start + 1} * 1.5em)` }} aria-hidden="true" />
      ))}
      {since.cuts.map((line) => (
        <div key={`cut-${line}`} className="since-cut" style={{ top: `calc(8px + ${line - 1} * 1.5em)` }} aria-hidden="true" />
      ))}
    </>
  )
}

/** The clicked line's marker in rendered Markdown, measured again when the text or its size changes. */
export function RenderedLineMark({ path, text, box }: { path: string; text: string; box: RefObject<HTMLElement | null> }) {
  const line = useMarkedLine(path, useMemo(() => countLines(text), [text]))
  const [at, setAt] = useState<ReturnType<typeof renderedLineBox>>(null)
  // Not a layout effect: on the first mount those run before the parent's `box` ref is set.
  useEffect(() => {
    const el = box.current
    if (line === null || !el) return setAt(null)
    const place = () => setAt(renderedLineBox(el, line))
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    return () => ro.disconnect()
  }, [line, text, box])
  return line === null || !at ? null : <div className="line-mark" style={at} aria-hidden="true" />
}
