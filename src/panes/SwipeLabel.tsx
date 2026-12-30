import { useLayoutEffect, type RefObject } from 'react'
import { useSwipes, type SwipePane, type SwipeView } from '../lib/swipe'

/** What letting go will do, at the edge the swipe comes from; solid once it will. */
export function SwipeLabel({ view }: { view: SwipeView | null }) {
  if (!view) return null
  const text =
    view.kind === 'close' ? (view.ready ? 'Let go to close' : 'Pull to close') : `${view.kind === 'back' ? 'Back' : 'Forward'}: ${view.name}`
  return (
    <div className="swipe-hint" aria-hidden="true">
      <span className={`swipe-label ${view.kind}${view.ready ? ' ready' : ''}`}>{text}</span>
    </div>
  )
}

/** Moves `el` down with a pull; returns what puts it back. */
export function follow(el: Pick<HTMLElement, 'style'> | null, view: SwipeView | null) {
  if (!el || view?.kind !== 'close') return
  el.style.transform = `translateY(${view.pull}px)`
  return () => void (el.style.transform = '')
}

/** The swipes of a pane that shows a file, read over `body`. `page` is what follows a pull. A component of its own, so
 *  that a moving finger draws only this and not the file again. */
export function Swipes({ body, pane, page = body }: { body: RefObject<HTMLElement | null>; pane: SwipePane | null; page?: RefObject<HTMLElement | null> }) {
  const view = useSwipes(body, pane)
  useLayoutEffect(() => follow(page.current, view), [page, view])
  return <SwipeLabel view={view} />
}
