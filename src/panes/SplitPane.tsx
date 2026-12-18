import type { IDockviewPanelProps } from 'dockview-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AiMark } from '../AiPresence'
import { api, type TextFile } from '../lib/api'
import { baseName } from '../lib/pins'
import { paneLoaded, paneMedia } from '../lib/paneControlStore'
import { useApp } from '../lib/store'
import { isUnder } from '../lib/tabs'
import { kindOf } from '../lib/fileKind'
import { zoomTargetOf } from '../lib/zoom'
import { OverlaySvg, usePaneControl, usePaneLayout } from './PaneOverlay'
import { TextZoom, useKeepReadingPosition } from './PreviewZoom'
import { Body } from './ViewerPane'

const MEDIA = ['image', 'video', 'audio']

/** A file the AI split beside the preview, read-only. The owner closes it with the pane's x. Its text takes the
 *  preview font size; it has no zoom controls of its own and its images and video do not zoom. The AI can scroll it,
 *  highlight it and draw over it through the bridge's pane tools (`PaneOverlay.tsx`); none of that is saved. */
export function SplitPane({ params }: IDockviewPanelProps<{ path?: unknown }>) {
  const app = useApp()
  const path = typeof params.path === 'string' ? params.path : null
  const [rev, setRev] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  useKeepReadingPosition(body)
  const { model, measured } = usePaneControl(path, body)
  const items = usePaneLayout(model, measured)
  const onText = useCallback((f: TextFile) => path && paneLoaded(path, f.content, f.size, f.truncated, f.binary, f.mtime_ms ?? 0), [path])
  // The file the pane shows now: a stat that comes back after the pane closed or moved to another file changes nothing.
  const shown = useRef<string | null>(path)
  useEffect(() => {
    shown.current = path
    return () => {
      shown.current = null
    }
  }, [path])
  const onMedia = useCallback(() => {
    if (path) api.stat(path).then((e) => shown.current === path && paneMedia(path, e.size, Math.round(e.mtime * 1000))).catch(() => {})
  }, [path])

  useEffect(() => {
    if (path && app.changed.includes(path)) setRev((r) => r + 1)
  }, [app.tick]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!path || !MEDIA.includes(kindOf(path))) return
    let live = true
    api.stat(path).then((e) => live && paneMedia(path, e.size, Math.round(e.mtime * 1000))).catch(() => {})
    return () => {
      live = false
    }
  }, [path, rev])

  if (!path || !app.root || !isUnder(app.root, path))
    return (
      <div className="viewer">
        <div className="empty">This pane's file is not in the open folder.</div>
      </div>
    )
  return (
    <div className="viewer">
      <div className="viewer-head">
        <div className="viewer-title">
          <div className="viewer-name">
            <AiMark />
            <strong>{baseName(path)}</strong>
          </div>
          <span className="dim ellipsis">{path}</span>
        </div>
        <button onClick={() => navigator.clipboard.writeText(path)}>Copy path</button>
      </div>
      <div className="pane-stage">
        <div className="viewer-body pane-body" ref={body} data-sel-path={path}>
          {zoomTargetOf(kindOf(path)) === 'text' ? (
            <TextZoom>
              <Body key={path} path={path} rev={rev} onText={onText} onMedia={onMedia} />
            </TextZoom>
          ) : (
            <Body key={path} path={path} rev={rev} onText={onText} onMedia={onMedia} />
          )}
          <OverlaySvg items={items.lines} layer="lines" />
        </div>
        <OverlaySvg items={items.pane} layer="pane" />
      </div>
    </div>
  )
}
