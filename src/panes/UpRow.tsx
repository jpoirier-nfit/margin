import { upRowGoes } from '../lib/crumbs'

/** The ".." row at the top of a files tree. A click, a double click or Enter goes up one level. Hook-free. */
export function UpRow({ onUp }: { onUp: () => void }) {
  return (
    <div
      className="tree-row tree-up"
      role="button"
      tabIndex={0}
      aria-label="Up to the parent folder"
      title="Up to the parent folder (Cmd-Up)"
      style={{ paddingLeft: 8 }}
      onClick={(e) => upRowGoes(e.detail) && onUp()}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
        // Enter on a tree row renames it; on this row it only goes up.
        e.preventDefault()
        e.stopPropagation()
        onUp()
      }}
    >
      <span className="caret">↑</span>
      <span className="name">..</span>
    </div>
  )
}
