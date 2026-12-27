import type { IDockviewPanelProps } from 'dockview-react'
import { listen } from '@tauri-apps/api/event'
import { ask } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useEffect, useReducer, useRef, useState } from 'react'
import { api as backend } from '../lib/api'
import { getDock } from '../lib/dock'
import { useSettings } from '../lib/settingsStore'
import { paneGesture, trailStep, type Point } from '../lib/webGesture'
import { goInPane, noteFrameGone, noteFrameLoaded, noteFrameShown, notePointer, useWebHistory, type Direction } from '../lib/webHistory'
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

/** `BLOCKED_URL_CHARS` in `lib.rs`: a notice this long may be a cut-off address. */
export const BLOCKED_URL_CHARS = 300

/**
 * The address a blocked-navigation notice may offer to open in the default browser, or null. The guard cannot tell a
 * clicked link from a script or a redirect (wry gives it only the URL), so nothing opens by itself: the owner has to
 * press the notice's button. Only `http:`/`https:` to a host that is not loopback, with no user name, and never an
 * address that may have been cut to the notice's length.
 */
export function blockedLinkToOpen(notice: string | null): string | null {
  if (!notice || notice.length >= BLOCKED_URL_CHARS) return null
  for (let i = 0; i < notice.length; i++) {
    const c = notice.charCodeAt(i)
    if (c <= 0x20 || c >= 0x7f || c === 0x5c) return null
  }
  if (!notice.startsWith('http://') && !notice.startsWith('https://')) return null
  let u: URL
  try {
    u = new URL(notice)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username !== '' || u.password !== '') return null
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  const loopback =
    host === '' || host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127\.\d+\.\d+\.\d+$/.test(host)
  return loopback ? null : u.href
}

export interface WebPaneBodyProps {
  target: WebPaneTarget
  view: WebPaneView
  /** A navigation the guard refused while this pane was on screen. */
  notice: string | null
  onReload: () => void
  onOpenInBrowser: (url: string) => void
  /** Opens a blocked external link in the default browser; called only from the notice's button. */
  onOpenBlocked?: (url: string) => void
  onDismissNotice: () => void
  onLoad: (attempt: number) => void
  /** Whether the pane has a page to go back or forward to. */
  can?: { back: boolean; forward: boolean }
  onGo?: (to: Direction) => void
  /** The pointer went over the page (true) or left it. */
  onPointer?: (over: boolean) => void
}

/** What a web pane draws for a target and a step; no state of its own. */
export function WebPaneBody({ target, view, notice, onReload, onOpenInBrowser, onOpenBlocked, onDismissNotice, onLoad, can, onGo, onPointer }: WebPaneBodyProps) {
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
  const blockedLink = blockedLinkToOpen(notice)
  return (
    <div className="viewer">
      <div className="viewer-head">
        <div className="viewer-title">
          <div className="viewer-name">
            {bookmark.locked && <LockMark />}
            <strong>{bookmark.name}</strong>
          </div>
          <span className="dim ellipsis web-url" title={url}>{url}</span>
          <div className="web-tools">
            <button className="web-step" title="Back" aria-label="Back" disabled={!can?.back} onClick={() => onGo?.('back')}>‹</button>
            <button className="web-step" title="Forward" aria-label="Forward" disabled={!can?.forward} onClick={() => onGo?.('forward')}>›</button>
            <button title="Load the bookmark's address again" onClick={onReload}>Reload</button>
            <button title="Open this address in the default browser" onClick={() => onOpenInBrowser(url)}>Open in browser</button>
          </div>
        </div>
      </div>
      {notice && (
        <div className="web-notice" role="status">
          <span>
            Blocked a page from going to <code>{notice}</code>. Web panes show only http and https on 127.0.0.1 and localhost.
          </span>
          {blockedLink && onOpenBlocked && (
            <button type="button" title="Open this link in the default browser" onClick={() => onOpenBlocked(blockedLink)}>
              Open in browser
            </button>
          )}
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
              onMouseEnter={() => onPointer?.(true)}
              onMouseLeave={() => onPointer?.(false)}
            />
          </>
        )}
      </div>
    </div>
  )
}

/** The line a mouse gesture has drawn so far, over the pane; nothing when there is no gesture. */
export function GestureTrail({ points }: { points: Point[] }) {
  if (points.length === 0) return null
  return (
    <svg className="web-trail" aria-hidden="true">
      <polyline points={points.map((p) => `${p.x},${p.y}`).join(' ')} />
    </svg>
  )
}

/** A bookmark's page in a sandboxed frame. Only the pane in front has a frame; closing the pane removes it. */
export function WebPane({ api, params }: IDockviewPanelProps<{ bookmark?: unknown }>) {
  const { webBookmarks, webGestures } = useSettings()
  const target = resolveWebPane(params, webBookmarks, appOrigin())
  const url = target.ok ? target.url : null
  const name = target.ok ? target.bookmark.name : null
  const [view, step] = useReducer(webPaneStep, api.isVisible, initialWebPaneView)
  const [notice, setNotice] = useState<string | null>(null)
  const [trail, setTrail] = useState<Point[]>([])
  const box = useRef<HTMLDivElement>(null)
  const can = useWebHistory(api.id)
  const hasFrame = target.ok && (view.phase === 'loading' || view.phase === 'ready')

  useEffect(() => {
    if (!hasFrame) return
    noteFrameShown(api.id)
    return () => noteFrameGone(api.id)
  }, [hasFrame, api])
  const armGestures = (on: boolean) => void backend.webPaneGestures(on ? api.id : null).catch(() => undefined)
  useEffect(() => {
    if (!hasFrame || !webGestures) return
    const off = listen<{ pane: string; dx: number; dy: number }>('web-pane-gesture', (e) => {
      const to = paneGesture(e.payload, api.id, webGestures)
      if (to) goInPane(api.id, to)
    })
    const offTrail = listen<{ pane: string; at: Point | null }>('web-pane-trail', (e) => {
      const place = box.current?.getBoundingClientRect()
      if (place) setTrail((t) => trailStep(t, e.payload, api.id, place))
    })
    return () => {
      armGestures(false)
      setTrail([])
      void off.then((f) => f(), () => undefined)
      void offTrail.then((f) => f(), () => undefined)
    }
  }, [hasFrame, webGestures, api])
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
    <div className="web-pane" data-web-pane={api.id} ref={box}>
      <WebPaneBody
        target={target}
        view={view}
        notice={notice}
        onReload={() => step({ type: 'reload' })}
        onOpenInBrowser={(u) => void openInBrowser(u)}
        onOpenBlocked={(u) => {
          const link = blockedLinkToOpen(u)
          if (link) void openUrl(link)
          setNotice(null)
        }}
        onDismissNotice={() => setNotice(null)}
        onLoad={(attempt) => {
          // The frame's first page replaces its blank one; each later load is a navigation.
          if (view.phase === 'ready') noteFrameLoaded(api.id)
          step({ type: 'loaded', attempt })
        }}
        can={can}
        onGo={(to) => goInPane(api.id, to)}
        onPointer={(over) => {
          notePointer(api.id, over)
          armGestures(over && webGestures)
        }}
      />
      <GestureTrail points={trail} />
    </div>
  )
}
