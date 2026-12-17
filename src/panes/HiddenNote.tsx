import { hiddenNote } from '../lib/hidden'

/** "N hidden" footer note; clicking it shows or hides the held-back files for one view. */
export function HiddenNote({ count, revealed, onToggle }: { count: number; revealed: boolean; onToggle: () => void }) {
  const text = hiddenNote(count, revealed)
  if (!text) return null
  return (
    <button className="hidden-note" onClick={onToggle} title="System files hidden by the View menu setting">
      {text}
    </button>
  )
}
