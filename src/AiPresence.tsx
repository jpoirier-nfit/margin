import { useEffect, useState } from 'react'
import { bridgeStatus, refreshActivity } from './lib/bridge'
import { baseName } from './lib/pins'
import { agoText, PRESENCE_LABEL, usePresence, type Activity } from './lib/presence'
import { closeFileTab, restoreTab, useApp } from './lib/store'
import { isHiddenTab, type Tab } from './lib/tabs'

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
    void refreshActivity()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const ago = ageSecs === null ? null : `last command ${agoText(ageSecs)}`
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
          <PresencePopover activity={activity} port={port} ageSecs={ageSecs} />
        </>
      )}
    </span>
  )
}

/** The indicator's popover: where the bridge listens (never its token), the last call, its time and the count. */
export function PresencePopover({ activity, port, ageSecs }: { activity: Activity | null; port: number | null; ageSecs: number | null }) {
  const at = activity?.lastAtMs ? new Date(activity.lastAtMs).toLocaleTimeString() : null
  return (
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
        hides it below the toolbar instead; Option-click the tab's x, or the chip's x, to close it anyway.
      </p>
    </div>
  )
}

/** Tabs the AI opened and the owner closed while it was active. Shown only while there is one. */
export function AiHiddenStrip() {
  const { tabs } = useApp()
  return <HiddenChips hidden={tabs.tabs.filter(isHiddenTab)} />
}

/** One chip per hidden tab: a click shows the tab again, its x closes it even while the AI is active. */
export function HiddenChips({ hidden }: { hidden: Tab[] }) {
  if (hidden.length === 0) return null
  return (
    <div className="ai-hidden" role="region" aria-label="Hidden AI tabs">
      <span className="dim" title="Tabs the AI opened that you closed while it was active. Click one to show it again.">
        Hidden AI tabs
      </span>
      {hidden.map((t) => (
        <span key={t.path} className="ai-chip">
          <button className="ai-chip-show" title={`Show ${t.path}`} onClick={() => restoreTab(t.path)}>
            <AiMark />
            {baseName(t.path)}
          </button>
          <button
            className="ai-chip-x"
            title="Close anyway"
            aria-label={`Close ${baseName(t.path)} anyway`}
            onClick={() => void closeFileTab(t.path, true)}
          >
            x
          </button>
        </span>
      ))}
    </div>
  )
}
