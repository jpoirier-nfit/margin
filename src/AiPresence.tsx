import { useEffect, useState, type ReactNode } from 'react'
import { CONNECT_TITLE, useConnectAgent } from './ConnectClaude'
import { bridgeStatus, refreshActivity } from './lib/bridge'
import { baseName } from './lib/pins'
import { ageText, agoText, PRESENCE_LABEL, usePresence, type Activity } from './lib/presence'
import { closeFileTab, restoreTab, useApp } from './lib/store'
import { isHiddenTab, type Tab } from './lib/tabs'
import { MiddleName } from './MiddleName'

const CONNECT_LABEL = 'Connect AI agent'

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
 * whether the AI is thinking between them. A click shows the full line, the bridge address, the last call, the count
 * and Connect AI agent. With no agent connected the pill is that button: a click copies the command and shows the same.
 * Tabs the AI opened and the owner closed while it was active are chips in this menu, and the pill counts them.
 */
export function AiPresence() {
  const { kind, ageSecs, activity } = usePresence()
  const hidden = useApp().tabs.tabs.filter(isHiddenTab)
  const [open, setOpen] = useState(false)
  const [port, setPort] = useState<number | null>(null)
  const { note, connect } = useConnectAgent()

  useEffect(() => {
    if (!open) return
    bridgeStatus().then((s) => setPort(s?.port ?? null), () => setPort(null))
    void refreshActivity()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const connected = ageSecs !== null
  const ago = connected ? `last command ${agoText(ageSecs)}` : null
  return (
    <span className="shortcuts-wrap">
      <button
        className={`ai-presence ai-${kind}${open ? ' on' : ''}`}
        aria-label={`${ago ? `${PRESENCE_LABEL[kind]}, ${ago}` : CONNECT_LABEL}${hidden.length ? `, ${hidden.length} hidden` : ''}`}
        aria-expanded={open}
        title={connected ? undefined : CONNECT_TITLE}
        onClick={() => {
          if (!connected && !open) void connect()
          setOpen(!open)
        }}
      >
        <span className="ai-dot" aria-hidden="true" />
        {connected ? PRESENCE_LABEL[kind] : CONNECT_LABEL}
        {connected && <span className="dim"> · {ageText(ageSecs)}</span>}
        {hidden.length > 0 && <span className="dim"> · {hidden.length} hidden</span>}
      </button>
      {open && (
        <>
          <div className="shortcuts-backdrop" onClick={() => setOpen(false)} />
          <PresencePopover activity={activity} port={port} ageSecs={ageSecs}>
            <div className="ai-line">{ago ? `${PRESENCE_LABEL[kind]} · ${ago}` : PRESENCE_LABEL[kind]}</div>
            <HiddenChips hidden={hidden} onShow={() => setOpen(false)} />
            <div className="ai-connect">
              <button title={CONNECT_TITLE} onClick={() => void connect()}>{CONNECT_LABEL}</button>
              {note && <span className="dim" role="status">{note}</span>}
            </div>
          </PresencePopover>
        </>
      )}
    </span>
  )
}

/** The indicator's popover: `children` first, then where the bridge listens (never its token), the last call, its time
 *  and the count. */
export function PresencePopover({ activity, port, ageSecs, children }: { activity: Activity | null; port: number | null; ageSecs: number | null; children?: ReactNode }) {
  const at = activity?.lastAtMs ? new Date(activity.lastAtMs).toLocaleTimeString() : null
  return (
    <div className="shortcuts ai-pop" role="dialog" aria-label="Claude bridge activity">
      {children}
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
        hides it in this menu instead; Option-click the tab's x, or the chip's x, to close it anyway.
      </p>
    </div>
  )
}

/** One chip per hidden tab: a click shows the tab again (then `onShow`), its x closes it even while the AI is active. */
export function HiddenChips({ hidden, onShow }: { hidden: Tab[]; onShow?: () => void }) {
  if (hidden.length === 0) return null
  return (
    <div className="ai-hidden" role="region" aria-label="Hidden AI tabs">
      <span className="dim" title="Tabs the AI opened that you closed while it was active. Click one to show it again.">
        Hidden AI tabs
      </span>
      {hidden.map((t) => (
        <span key={t.path} className="ai-chip">
          <button className="ai-chip-show" title={`Show ${t.path}`} onClick={() => { restoreTab(t.path); onShow?.() }}>
            <AiMark />
            <span className="ai-chip-name"><MiddleName name={baseName(t.path)} /></span>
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
