import { HIDDEN_CATEGORIES, withCategory, withCustom, withShowInTree } from './lib/hidden'
import { setHidden, useHidden } from './lib/hiddenStore'

/** The "Show hidden files in the tree" switch: off leaves hidden files out of the files tree, on draws them dimmed. */
export function TreeHiddenSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="hidden-tree">
      <label className="hidden-cat">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
        <span>
          Show hidden files in the tree
          <span className="dim hidden-examples">
            {on ? 'Hidden files show in the tree, dimmed.' : 'Hidden files are left out of the tree; a folder holding only hidden files looks empty.'}
          </span>
        </span>
      </label>
    </div>
  )
}

/** The "Hide system files" section of the View menu. */
export function HiddenMenu() {
  const s = useHidden()
  return (
    <div className="hidden-menu">
      <div className="hidden-title">Hide system files</div>
      {HIDDEN_CATEGORIES.map((c) => (
        <label key={c.id} className="hidden-cat" title={c.examples}>
          <input
            type="checkbox"
            checked={s.categories[c.id]}
            onChange={(e) => setHidden(withCategory(s, c.id, e.target.checked))}
          />
          <span>
            {c.label}
            <span className="dim hidden-examples">{c.examples}</span>
          </span>
        </label>
      ))}
      <label className="hidden-custom">
        Custom patterns, one per line
        <textarea
          value={s.custom}
          rows={3}
          spellCheck={false}
          placeholder={'*.orig\nscratch/'}
          onChange={(e) => setHidden(withCustom(s, e.target.value))}
        />
      </label>
      <div className="dim hidden-help">
        * and ? match within a name; a trailing / matches folders only; a line of only * and ? is ignored.
      </div>
      <TreeHiddenSwitch on={s.showInTree} onChange={(on) => setHidden(withShowInTree(s, on))} />
    </div>
  )
}
