import type { IDockviewPanelProps } from 'dockview-react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { AiMark } from '../AiPresence'
import { api, type TextFile } from '../lib/api'
import { useFileRev } from '../lib/fileRev'
import { baseName } from '../lib/pins'
import { paneLoaded, paneMedia } from '../lib/paneControlStore'
import { useApp } from '../lib/store'
import { isUnder } from '../lib/tabs'
import { isVector, kindOf } from '../lib/fileKind'
import { forgetMediaZoom, splitZoomId } from '../lib/previewZoom'
import { splitSwipes } from '../lib/swipePanes'
import { zoomTargetOf } from '../lib/zoom'
import { OverlaySvg, usePaneControl, usePaneLayout } from './PaneOverlay'
import { TextZoom, useKeepReadingPosition, ZoomControls } from './PreviewZoom'
import { Swipes } from './SwipeLabel'
import { Body } from './ViewerPane'

const MEDIA = ['image', 'video', 'audio']

/** A file the AI split beside the preview, or the owner did by dragging its tab (`params.owner`), read-only. The owner
 *  closes it with the pane's x. Its text takes the preview font size; it has no zoom controls of its own and its images
 *  and video do not zoom, except an SVG in the owner's pane (in the AI's, drawings lie over it). The AI can scroll its own, highlight it and draw over it through the bridge's pane tools
 *  (`PaneOverlay.tsx`); none of that is saved. The owner's pane has no such model (`aiPath` is null). */
export function SplitPane({ api: panel, params }: IDockviewPanelProps<{ path?: unknown; owner?: unknown }>) {
  const app = useApp()
  const path = typeof params.path === 'string' ? params.path : null
  const aiPath = params.owner === true ? null : path
  const rev = useFileRev(path, app.tick, app.changed)
  const opened = useMemo(() => Date.now(), [path])
  const body = useRef<HTMLDivElement>(null)
  useKeepReadingPosition(body)
  const { model, measured } = usePaneControl(aiPath, body)
  const items = usePaneLayout(model, measured)
  const onText = useCallback((f: TextFile) => aiPath && paneLoaded(aiPath, f.content, f.size, f.truncated, f.binary, f.mtime_ms ?? 0), [aiPath])
  // The file the pane shows now: a stat that comes back after the pane closed or moved to another file changes nothing.
  const shown = useRef<string | null>(aiPath)
  useEffect(() => {
    shown.current = aiPath
    return () => {
      shown.current = null
    }
  }, [aiPath])
  const onMedia = useCallback(() => {
    if (aiPath) api.stat(aiPath).then((e) => shown.current === aiPath && paneMedia(aiPath, e.size, Math.round(e.mtime * 1000))).catch(() => {})
  }, [aiPath])

  useEffect(() => {
    if (!aiPath || !MEDIA.includes(kindOf(aiPath))) return
    let live = true
    api.stat(aiPath).then((e) => live && paneMedia(aiPath, e.size, Math.round(e.mtime * 1000))).catch(() => {})
    return () => {
      live = false
    }
  }, [aiPath, rev])

  const zoomId = path && !aiPath && isVector(path) ? splitZoomId(path) : undefined
  useEffect(() => {
    if (zoomId) return () => forgetMediaZoom(zoomId)
  }, [zoomId])

  const stage = useRef<HTMLDivElement>(null)
  const swipes = useMemo(() => (path ? splitSwipes({ ...params, path }, () => panel.close()) : null), [path, params, panel])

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
            {aiPath && <AiMark />}
            <strong>{baseName(path)}</strong>
          </div>
          <span className="dim ellipsis preview-path" title={path}>{path}</span>
        </div>
        {zoomId && <ZoomControls path={zoomId} target="image" />}
        <button onClick={() => navigator.clipboard.writeText(path)}>Copy path</button>
      </div>
      <Swipes body={body} pane={swipes} page={stage} />
      <div className="pane-stage" ref={stage}>
        <div className="viewer-body pane-body" ref={body} data-sel-path={path}>
          {zoomTargetOf(kindOf(path)) === 'text' ? (
            <TextZoom>
              <Body key={path} path={path} rev={rev} opened={opened} onText={onText} onMedia={onMedia} highlights={model?.highlights} />
            </TextZoom>
          ) : (
            <Body key={path} path={path} rev={rev} opened={opened} zoomId={zoomId} onText={onText} onMedia={onMedia} />
          )}
          <OverlaySvg items={items.lines} layer="lines" />
        </div>
        <OverlaySvg items={items.pane} layer="pane" />
      </div>
    </div>
  )
}
