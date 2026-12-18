import type { IDockviewPanelProps } from 'dockview-react'
import { useEffect, useRef, useState } from 'react'
import { AiMark } from '../AiPresence'
import { baseName } from '../lib/pins'
import { useApp } from '../lib/store'
import { isUnder } from '../lib/tabs'
import { kindOf } from '../lib/fileKind'
import { zoomTargetOf } from '../lib/zoom'
import { TextZoom, useKeepReadingPosition } from './PreviewZoom'
import { Body } from './ViewerPane'

/** A file the AI split beside the preview, read-only. The owner closes it with the pane's x. Its text takes the
 *  preview font size; it has no zoom controls of its own and its images and video do not zoom. */
export function SplitPane({ params }: IDockviewPanelProps<{ path?: unknown }>) {
  const app = useApp()
  const path = typeof params.path === 'string' ? params.path : null
  const [rev, setRev] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  useKeepReadingPosition(body)

  useEffect(() => {
    if (path && app.changed.includes(path)) setRev((r) => r + 1)
  }, [app.tick]) // eslint-disable-line react-hooks/exhaustive-deps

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
      <div className="viewer-body" ref={body} data-sel-path={path}>
        {zoomTargetOf(kindOf(path)) === 'text' ? (
          <TextZoom>
            <Body key={path} path={path} rev={rev} />
          </TextZoom>
        ) : (
          <Body key={path} path={path} rev={rev} />
        )}
      </div>
    </div>
  )
}
