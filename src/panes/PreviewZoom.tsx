import { useCallback, useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { kindOf } from '../lib/fileKind'
import { isTextEntry } from '../lib/keys'
import {
  getFontSize, panMedia, resetFontSize, setFontSize, setGeom, setMediaZoom, shownScale, stepFontSize,
  stepMediaZoom, useMediaZoom, zoomMediaBy,
} from '../lib/previewZoom'
import type { MediaType } from '../lib/settings'
import { useSettings } from '../lib/settingsStore'
import {
  canPan, clampFont, FONT_MAX, FONT_MIN, layout, percent, wheelAction, wheelFontSteps, ZOOM_MAX, ZOOM_MIN, zoomKey,
  type KeyLike, type ZoomTarget, zoomTargetOf,
} from '../lib/zoom'

/** WebKit's trackpad pinch: `scale` grows from 1 over one gesture. */
type GestureLike = Event & { scale?: number; clientX?: number; clientY?: number }

/** Sets the text preview font size as `--preview-font`; the code, Markdown, CSV and hex styles size from it. */
export function TextZoom({ children }: { children: ReactNode }) {
  const { preview } = useSettings()
  return (
    <div className="text-zoom" style={{ '--preview-font': `${clampFont(preview.fontSize)}px` } as CSSProperties}>
      {children}
    </div>
  )
}

/** What the Preview pane zooms: nothing while the note editor or a Diff tab shows, else by the file's kind. */
export function viewerZoomTarget(path: string | null, editing: boolean, diffShown: boolean): ZoomTarget | null {
  return path && !editing && !diffShown ? zoomTargetOf(kindOf(path)) : null
}

/**
 * Cmd-+ (Cmd-=), Cmd-- and Cmd-0 for the preview. Returns true when it handled the key. Nothing happens while
 * a text field or contenteditable has the key, or when the preview shows something that does not zoom.
 */
export function previewZoomKey(e: KeyLike & { target: EventTarget | null }, path: string, target: ZoomTarget | null): boolean {
  if (!target || isTextEntry(e.target)) return false
  const key = zoomKey(e)
  if (!key) return false
  if (target === 'text') {
    if (key === 'reset') resetFontSize()
    else stepFontSize(key === 'in' ? 1 : -1)
  } else if (key === 'reset') setMediaZoom(path, target, 1)
  else stepMediaZoom(path, target, key === 'in' ? 1 : -1)
  return true
}

interface Input {
  onWheel: (e: WheelEvent) => void
  onGesture: (e: GestureLike) => void
}

/** Text: Cmd or Ctrl with the wheel, or a pinch, changes the font size; a plain wheel is left to scroll. */
export function textZoomInput(el: Pick<HTMLElement, 'clientHeight'>): Input {
  let acc = 0
  let pinchFrom: number | null = null
  return {
    onWheel: (e) => {
      const a = wheelAction('text', e, el.clientHeight)
      if (a?.kind !== 'font') return
      e.preventDefault()
      if (pinchFrom !== null) return
      const r = wheelFontSteps(acc, a.dy)
      acc = r.acc
      if (r.steps) stepFontSize(r.steps)
    },
    onGesture: (e) => {
      e.preventDefault()
      const s = e.scale ?? 1
      if (e.type === 'gesturestart') pinchFrom = getFontSize()
      else if (e.type === 'gestureend') pinchFrom = null
      else if (pinchFrom !== null && Number.isFinite(s) && s > 0) setFontSize(pinchFrom * s)
    },
  }
}

/**
 * Images and video: a plain wheel or a pinch zooms at the cursor, Shift-wheel pans. While a WebKit pinch
 * gesture runs, the wheel events it also sends are dropped so one pinch zooms once.
 */
export function mediaZoomInput(box: Pick<HTMLElement, 'clientHeight' | 'getBoundingClientRect'>, path: string, type: MediaType): Input {
  let pinch: number | null = null
  const at = (e: { clientX?: number; clientY?: number }) => {
    const r = box.getBoundingClientRect()
    return { x: (e.clientX ?? r.left + r.width / 2) - r.left, y: (e.clientY ?? r.top + r.height / 2) - r.top }
  }
  return {
    onWheel: (e) => {
      const a = wheelAction(type, e, box.clientHeight)
      if (!a) return
      e.preventDefault()
      if (a.kind === 'pan') panMedia(path, type, a.dx, a.dy)
      else if (a.kind === 'zoom' && pinch === null) zoomMediaBy(path, type, a.factor, at(e))
    },
    onGesture: (e) => {
      e.preventDefault()
      const s = e.scale ?? 1
      if (e.type === 'gesturestart') pinch = 1
      else if (e.type === 'gestureend') pinch = null
      else if (pinch !== null && Number.isFinite(s) && s > 0) {
        zoomMediaBy(path, type, s / pinch, at(e))
        pinch = s
      }
    },
  }
}

const GESTURES = ['gesturestart', 'gesturechange', 'gestureend']

function listen(el: HTMLElement, { onWheel, onGesture }: Input) {
  el.addEventListener('wheel', onWheel, { passive: false })
  for (const t of GESTURES) el.addEventListener(t, onGesture)
  return () => {
    el.removeEventListener('wheel', onWheel)
    for (const t of GESTURES) el.removeEventListener(t, onGesture)
  }
}

/** Installs `textZoomInput` on `ref` while `on`. */
export function useTextZoomWheel(ref: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const el = ref.current
    if (el && on) return listen(el, textZoomInput(el))
  }, [ref, on])
}

/**
 * An image or video that zooms (see `mediaZoomInput`); a zoomed image also pans by dragging. The element is
 * sized, not transformed, so images stay sharp and video controls keep their size.
 */
export function ZoomMedia({ path, src, type }: { path: string; src: string; type: MediaType }) {
  const box = useRef<HTMLDivElement>(null)
  const natural = useRef<{ w: number; h: number } | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const z = useMediaZoom(path, type)

  const measure = useCallback(() => {
    const b = box.current
    const n = natural.current
    if (b && n) setGeom(path, type, { nw: n.w, nh: n.h, bw: b.clientWidth, bh: b.clientHeight })
  }, [path, type])

  useEffect(() => {
    const b = box.current
    if (!b) return
    const ro = new ResizeObserver(measure)
    ro.observe(b)
    return () => ro.disconnect()
  }, [measure])

  useEffect(() => {
    const b = box.current
    if (b) return listen(b, mediaZoomInput(b, path, type))
  }, [path, type])

  const loaded = (w: number, h: number) => {
    natural.current = { w, h }
    measure()
  }
  const l = z.geom ? layout(z.view, z.geom) : null
  const pannable = type === 'image' && z.geom !== null && canPan(z.view, z.geom)
  const style = l ? { left: l.left, top: l.top, width: l.width, height: l.height } : undefined
  const cls = `zoom-content${l ? ' placed' : ''}`
  return (
    <div
      ref={box}
      className={`media zoomable${pannable ? ' pannable' : ''}`}
      onPointerDown={(e) => {
        if (!pannable || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, y: e.clientY }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        panMedia(path, type, d.x - e.clientX, d.y - e.clientY)
        drag.current = { x: e.clientX, y: e.clientY }
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      {type === 'image' ? (
        <img className={cls} src={src} alt={path} style={style} draggable={false}
          onLoad={(e) => loaded(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />
      ) : (
        <video className={cls} src={src} style={style} controls
          onLoadedMetadata={(e) => loaded(e.currentTarget.videoWidth, e.currentTarget.videoHeight)} />
      )}
    </div>
  )
}

function TextZoomControls() {
  const size = clampFont(useSettings().preview.fontSize)
  return (
    <span className="zoom-controls">
      <button title="Smaller text (Cmd--)" disabled={size <= FONT_MIN} onClick={() => stepFontSize(-1)}>-</button>
      <button className="zoom-value" title="Text size: click for the default (Cmd-0)" onClick={resetFontSize}>{size} px</button>
      <button title="Larger text (Cmd-+)" disabled={size >= FONT_MAX} onClick={() => stepFontSize(1)}>+</button>
    </span>
  )
}

function MediaZoomControls({ path, type }: { path: string; type: MediaType }) {
  const z = useMediaZoom(path, type)
  const scale = shownScale(z)
  const shown = scale === null ? (z.view.zoom === 'fit' ? 'Fit' : percent(z.view.zoom)) : percent(scale)
  const fit = z.view.zoom === 'fit'
  return (
    <span className="zoom-controls">
      <button title="Zoom out (Cmd--)" disabled={scale === null || scale <= ZOOM_MIN} onClick={() => stepMediaZoom(path, type, -1)}>-</button>
      <button className="zoom-value" title="Zoom: click for 100% (Cmd-0)" onClick={() => setMediaZoom(path, type, 1)}>{shown}</button>
      <button title="Zoom in (Cmd-+)" disabled={scale === null || scale >= ZOOM_MAX} onClick={() => stepMediaZoom(path, type, 1)}>+</button>
      <button className={fit ? 'on' : ''} title="Fit the whole file in the pane" onClick={() => setMediaZoom(path, type, 'fit')}>Fit</button>
      <button className={z.view.zoom === 1 ? 'on' : ''} title="Actual pixels" onClick={() => setMediaZoom(path, type, 1)}>100%</button>
    </span>
  )
}

/** The preview header's zoom controls: text size for text, a percentage with Fit and 100% for images and video. */
export function ZoomControls({ path, target }: { path: string; target: ZoomTarget | null }) {
  if (target === 'text') return <TextZoomControls />
  if (target) return <MediaZoomControls path={path} type={target} />
  return null
}
