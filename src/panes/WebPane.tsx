import type { IDockviewPanelProps } from 'dockview-react'
import { listen } from '@tauri-apps/api/event'
import { ask } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useEffect, useReducer, useRef, useState } from 'react'
import { api as backend } from '../lib/api'
import { getDock } from '../lib/dock'
import { useSettings } from '../lib/settingsStore'
import { appOrigin, blockedNoticePane, initialWebPaneView, resolveWebPane, webPaneStep, type WebPaneTarget, type WebPaneView } from '../lib/webPanes'
import { checkWebUrl } from '../lib/webUrl'

/**
 * The frame's sandbox. Without `allow-top-navigation*` and `allow-popups*` the page cannot replace Margin's window or
 * open another; without `allow-downloads` and `allow-modals` it cannot save files or block the app with a dialog. It
 * keeps its own origin (`allow-same-origin`) so a local app's module scripts, fetches and storage work as in a browser;
 * that origin is an http(s) loopback address, never Margin's own (`checkWebUrl` refuses `appOrigin`), so the page
 * cannot reach Margin's window or its scripts.
 */
export const WEB_FRAME_SANDBOX = 'allow-scripts allow-same-origin allow-forms'

/**
 * The frame's referrer policy. `same-origin` sends no referrer to any other origin, so Margin's address
 * (`tauri://localhost`) never reaches the page, as `no-referrer` did. It is not `no-referrer` because under that policy
 * the Fetch standard sends `Origin: null` on a POST, so a page's own form posts failed an origin check (A-0338).
 */
export const WEB_FRAME_REFERRER_POLICY = 'same-origin'

export function LockMark() {
  return (
    <svg className="doc-spark" viewBox="0 0 12 12" width="11" height="11" role="img" aria-label="Locked">
      <title>Locked</title>
      <rect x="2" y="5.5" width="8" height="5.5" rx="1" fill="currentColor" />
      <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" stroke="currentColor" strokeWidth="1.3" fill="none" />
    </svg>
  )
}

/** Asks before the tab's x closes a locked web pane. True means close. */
export const confirmCloseLocked = (name: string): Promise<boolean> =>
  ask(`"${name}" is a locked web pane. Close it anyway?`, { title: 'Locked web pane', kind: 'warning', okLabel: 'Close', cancelLabel: 'Keep open' })

/** Opens a web pane's address in the default browser, only when `checkWebUrl` allows it. */
export function openInBrowser(url: string, open: (url: string) => Promise<void> = openUrl): Promise<void> | undefined {
  const check = checkWebUrl(url, appOrigin())
  return check.ok ? open(check.url) : undefined
}

export interface WebPaneBodyProps {
  target: WebPaneTarget
  view: WebPaneView
  /** A navigation the guard refused while this pane was on screen. */
  notice: string | null
  onReload: () => void
  onOpenInBrowser: (url: string) => void
  onDismissNotice: () => void
  onLoad: (attempt: number) => void
}

/** What a web pane draws for a target and a step; no state of its own. */
export function WebPaneBody({ target, view, notice, onReload, onOpenInBrowser, onDismissNotice, onLoad }: WebPaneBodyProps) {
  if (!target.ok)
    return (
      <div className="viewer">
        <div className="web-message" role="alert">
          <strong>{target.title}</strong>
          <p>{target.detail}</p>
        </div>
      </div>
    )
  const { bookmark, url } = target
  const host = new URL(url).host
  return (
    <div className="viewer">
      <div className="viewer-head">
        <div className="viewer-title">
          <div className="viewer-name">
            {bookmark.locked && <LockMark />}
            <strong>{bookmark.name}</strong>
          </div>
          <span className="dim ellipsis web-url" title={url}>{url}</span>
        </div>
        <button title="Load the bookmark's address again" onClick={onReload}>Reload</button>
        <button title="Open this address in the default browser" onClick={() => onOpenInBrowser(url)}>Open in browser</button>
      </div>
      {notice && (
        <div className="web-notice" role="status">
          <span>
            Blocked a page from going to <code>{notice}</code>. Web panes show only http and https on 127.0.0.1 and localhost.
          </span>
          <button className="toast-x" title="Dismiss" onClick={onDismissNotice}>x</button>
        </div>
      )}
      <div className="viewer-body web-body">
        {view.phase === 'checking' && <div className="empty">Connecting to {host}...</div>}
        {view.phase === 'down' && (
          <div className="web-message" role="alert">
            <strong>Nothing is answering at {host}</strong>
            <p>Start the server, or check its port, then retry.</p>
            <button onClick={onReload}>Retry</button>
          </div>
        )}
        {(view.phase === 'loading' || view.phase === 'ready') && (
          <>
            {view.phase === 'loading' && <div className="empty web-loading">Loading {host}...</div>}
            <iframe
              key={view.attempt}
              className="web-frame"
              src={url}
              title={bookmark.name}
              sandbox={WEB_FRAME_SANDBOX}
              referrerPolicy={WEB_FRAME_REFERRER_POLICY}
              onLoad={() => onLoad(view.attempt)}
            />
          </>
        )}
      </div>
    </div>
  )
}

/** A bookmark's page in a sandboxed frame. Only the pane in front has a frame; closing the pane removes it. */
export function WebPane({ api, params }: IDockviewPanelProps<{ bookmark?: unknown }>) {
  const { webBookmarks } = useSettings()
  const target = resolveWebPane(params, webBookmarks, appOrigin())
  const url = target.ok ? target.url : null
  const name = target.ok ? target.bookmark.name : null
  const [view, step] = useReducer(webPaneStep, api.isVisible, initialWebPaneView)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    const sub = api.onDidVisibilityChange((e) => step({ type: e.isVisible ? 'show' : 'hide' }))
    return () => sub.dispose()
  }, [api])
  useEffect(() => {
    if (name !== null) api.setTitle(name)
  }, [api, name])
  // An edited bookmark address is checked and loaded again.
  const shownUrl = useRef(url)
  useEffect(() => {
    if (url && url !== shownUrl.current) step({ type: 'reload' })
    shownUrl.current = url
  }, [url])
  useEffect(() => {
    if (view.phase !== 'checking' || !url) return
    let live = true
    const answer = (up: boolean) => live && step({ type: 'probed', attempt: view.attempt, up })
    backend.webPaneProbe(url).then(answer, () => answer(false))
    return () => {
      live = false
    }
  }, [view.phase, view.attempt, url])
  useEffect(() => {
    const off = listen<string>('web-pane-blocked', (e) => {
      const dock = getDock()
      const panes = (dock?.panels ?? []).map((p) => ({ id: p.id, visible: p.api.isVisible }))
      if (blockedNoticePane(panes, dock?.activePanel?.id) === api.id) setNotice(String(e.payload))
    })
    return () => void off.then((f) => f(), () => undefined)
  }, [api])

  return (
    <div className="web-pane" data-web-pane={api.id}>
      <WebPaneBody
        target={target}
        view={view}
        notice={notice}
        onReload={() => step({ type: 'reload' })}
        onOpenInBrowser={(u) => void openInBrowser(u)}
        onDismissNotice={() => setNotice(null)}
        onLoad={(attempt) => step({ type: 'loaded', attempt })}
      />
    </div>
  )
}
