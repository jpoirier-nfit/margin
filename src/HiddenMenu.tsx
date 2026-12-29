import { HIDDEN_CATEGORIES, withCategory, withCustom } from './lib/hidden'
import { setHidden, useHidden } from './lib/hiddenStore'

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
      <CustomPatterns />
    </div>
  )
}

/** The owner's own patterns; also under "Custom patterns" in Settings. */
export function CustomPatterns({ autoFocus }: { autoFocus?: boolean }) {
  const s = useHidden()
  return (
    <>
      <label className="hidden-custom">
        Custom patterns, one per line
        <textarea
          value={s.custom}
          rows={3}
          autoFocus={autoFocus}
          spellCheck={false}
          placeholder={'*.orig\nscratch/'}
          onChange={(e) => setHidden(withCustom(s, e.target.value))}
        />
      </label>
      <div className="dim hidden-help">
        * and ? match within a name; a trailing / matches folders only; a line of only * and ? is ignored.
      </div>
    </>
  )
}
