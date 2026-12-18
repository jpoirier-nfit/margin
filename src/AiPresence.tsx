import { useEffect, useState } from 'react'
import { bridgeStatus } from './lib/bridge'
import { baseName } from './lib/pins'
import { agoText, PRESENCE_LABEL, usePresence } from './lib/presence'
import { closeFileTab, restoreTab, useApp } from './lib/store'
import { isHiddenTab } from './lib/tabs'

/** A plain eight-point spark, drawn here, marking a tab the AI opened through the bridge. */
export function AiMark() {
  return (
    <svg className="doc-spark" viewBox="0 0 12 12" width="11" height="11" role="img" aria-label="Opened by the AI">
      <title>Opened by the AI</title>
      <path d="M6 1v10M1 6h10M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" fill="none" />
    </svg>
  )
}

/**
 * The toolbar's connection indicator. It reflects authenticated bridge calls only, so it cannot tell
 * whether the AI is thinking between them. A click shows the bridge address, the last call and the count.
 */
export function AiPresence() {
  const { kind, ageSecs, activity } = usePresence()
  const [open, setOpen] = useState(false)
  const [port, setPort] = useState<number | null>(null)

  useEffect(() => {
    if (!open) return
    bridgeStatus().then((s) => setPort(s?.port ?? null), () => setPort(null))
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const ago = ageSecs === null ? null : `last command ${agoText(ageSecs)}`
  const at = activity?.lastAtMs ? new Date(activity.lastAtMs).toLocaleTimeString() : null
  return (
    <span className="shortcuts-wrap">
      <button
        className={`ai-presence ai-${kind}${open ? ' on' : ''}`}
        aria-label={ago ? `${PRESENCE_LABEL[kind]}, ${ago}` : PRESENCE_LABEL[kind]}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="ai-dot" aria-hidden="true" />
        {PRESENCE_LABEL[kind]}
        {ago && <span className="dim"> · {ago}</span>}
      </button>
      {open && (
        <>
          <div className="shortcuts-backdrop" onClick={() => setOpen(false)} />
          <div className="shortcuts ai-pop" role="dialog" aria-label="Claude bridge activity">
            <dl>
              <dt>Bridge</dt>
              <dd>{port === null ? 'not running' : `127.0.0.1:${port}`}</dd>
              <dt>Last command</dt>
              <dd>{activity?.lastCall ?? 'none yet'}</dd>
              <dt>Last time</dt>
              <dd>{at && ageSecs !== null ? `${at} (${agoText(ageSecs)})` : 'none yet'}</dd>
              <dt>Calls this session</dt>
              <dd>{activity?.calls ?? 0}</dd>
            </dl>
            <p className="dim">
              Counts calls Claude makes to Margin's bridge, nothing else: it cannot know whether the AI is thinking.
              Active means a call in the last {activity?.activeSecs ?? 60} seconds, connected in the last{' '}
              {Math.round((activity?.connectedSecs ?? 300) / 60)} minutes. While the AI is active, closing a tab it opened
              hides it below the toolbar instead.
            </p>
          </div>
        </>
      )}
    </span>
  )
}

/** Tabs the AI opened and the owner closed while it was active. A chip shows its tab again; once the AI is no
 *  longer active, its x closes it. Shown only while there is one. */
export function AiHiddenStrip() {
  const { tabs } = useApp()
  const { kind } = usePresence()
  const hidden = tabs.tabs.filter(isHiddenTab)
  if (hidden.length === 0) return null
  return (
    <div className="ai-hidden" role="region" aria-label="Hidden by the AI">
      <span className="dim" title="Tabs the AI opened that you closed while it was active. Click one to show it again.">
        Hidden by the AI
      </span>
      {hidden.map((t) => (
        <span key={t.path} className="ai-chip">
          <button className="ai-chip-show" title={`Show ${t.path}`} onClick={() => restoreTab(t.path)}>
            <AiMark />
            {baseName(t.path)}
          </button>
          {kind !== 'active' && (
            <button className="ai-chip-x" title="Close" aria-label={`Close ${baseName(t.path)}`} onClick={() => void closeFileTab(t.path)}>
              x
            </button>
          )}
        </span>
      ))}
    </div>
  )
}
