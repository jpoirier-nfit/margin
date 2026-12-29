import { useSwipeHint, type Hint } from '../lib/swipe'

/** The label of a swipe in progress; it turns solid once letting go would act. */
export function SwipeLabel({ hint }: { hint: Hint | null }) {
  if (!hint) return null
  return (
    <div className="swipe-hint" aria-hidden="true">
      <span className={`swipe-label ${hint.at}${hint.solid ? ' solid' : ''}`}>{hint.text}</span>
    </div>
  )
}

/** The swipe label of `pane`, placed right above the body it lies over. */
export const SwipeHint = ({ pane }: { pane: string }) => <SwipeLabel hint={useSwipeHint(pane)} />
