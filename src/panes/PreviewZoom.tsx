import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { isVector, kindOf } from '../lib/fileKind'
import { isTextEntry } from '../lib/keys'
import {
  getFontSize, onBeforeFontChange, panMedia, resetFontSize, setFontSize, setGeom, setMediaZoom, shownScale, stepFontSize,
  stepMediaZoom, useMediaZoom, zoomMediaBy, type MediaZoom,
} from '../lib/previewZoom'
import type { MediaType } from '../lib/settings'
import { useSettings } from '../lib/settingsStore'
import {
  canPan, clampFont, DRAG_SLOP, dragPan, dragStartsPan, FONT_MAX, FONT_MIN, hasPixels, keptScrollTop, layout, percent,
  wheelAction, wheelFontSteps, ZOOM_MAX, ZOOM_MIN, zoomKey, type KeyLike, type ZoomTarget, zoomTargetOf,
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
type Target = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>

/** Adds the wheel listener (not passive, so it can stop the scroll) and the gesture listeners; returns the removal. */
export function listen(el: Target, { onWheel, onGesture }: Input) {
  const wheel = onWheel as EventListener
  const gesture = onGesture as EventListener
  el.addEventListener('wheel', wheel, { passive: false })
  for (const t of GESTURES) el.addEventListener(t, gesture)
  return () => {
    el.removeEventListener('wheel', wheel)
    for (const t of GESTURES) el.removeEventListener(t, gesture)
  }
}

export const attachTextZoom = (el: Target & Pick<HTMLElement, 'clientHeight'>) => listen(el, textZoomInput(el))
export const attachMediaZoom = (el: Target & Pick<HTMLElement, 'clientHeight' | 'getBoundingClientRect'>, path: string, type: MediaType) =>
  listen(el, mediaZoomInput(el, path, type))

/** Installs `textZoomInput` on `ref` while `on`. */
export function useTextZoomWheel(ref: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const el = ref.current
    if (el && on) return attachTextZoom(el)
  }, [ref, on])
}

type Scroller = Pick<HTMLElement, 'scrollTop' | 'scrollHeight'>

/** Keeps the same text at the top of `ref` when the text size changes; `onChange` also gets the size ratio. */
export function useKeepReadingPosition(ref: RefObject<Scroller | null>, onChange?: (ratio: number) => void) {
  const size = useSettings().preview.fontSize
  const before = useRef<{ top: number; height: number } | null>(null)
  const change = useRef(onChange)
  change.current = onChange
  useEffect(
    () =>
      onBeforeFontChange((from, to) => {
        const el = ref.current
        before.current = el ? { top: el.scrollTop, height: el.scrollHeight } : null
        change.current?.(to / from)
      }),
    [ref],
  )
  useLayoutEffect(() => {
    const el = ref.current
    const b = before.current
    before.current = null
    if (el && b) restoreReadingPosition(el, b)
  }, [size, ref])
}

/** Puts `el` back at the text that was at the top before the size changed (`before` is the old position and height). */
export function restoreReadingPosition(el: Scroller, before: { top: number; height: number }) {
  el.scrollTop = keptScrollTop(before, el.scrollHeight)
}

interface PointerLike {
  button: number
  buttons: number
  clientX: number
  clientY: number
  pointerId: number
}

/**
 * Dragging a zoomed image or video: a primary-button press that moves more than `DRAG_SLOP` pans, so a click
 * still reaches the video. On a video a press on the controls strip is left to the controls. `capture` takes
 * the pointer once the drag starts.
 */
export function mediaDrag(path: string, type: MediaType) {
  let d: { x: number; y: number; moved: boolean; id: number } | null = null
  return {
    down(e: PointerLike, pannable: boolean, mediaBottom: number) {
      d = pannable && e.button === 0 && dragStartsPan(type, e.clientY, mediaBottom)
        ? { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId }
        : null
    },
    move(e: PointerLike, capture: (id: number) => void) {
      if (!d) return
      if (!(e.buttons & 1)) {
        d = null
        return
      }
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_SLOP) return
      if (!d.moved) capture(d.id)
      const p = dragPan(d, { x: e.clientX, y: e.clientY })
      panMedia(path, type, p.dx, p.dy)
      d = { ...d, x: e.clientX, y: e.clientY, moved: true }
    },
    up() {
      d = null
    },
  }
}

/**
 * An image or video that zooms (see `mediaZoomInput`) and pans by dragging once zoomed past the pane (see
 * `mediaDrag`). The element is sized, not transformed, so images stay sharp and video controls keep their size.
 * `path` names its zoom: the file's path, or `splitZoomId` of it in a split pane.
 */
export function ZoomMedia({ path, src, type, alt = path }: { path: string; src: string; type: MediaType; alt?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const media = useRef<HTMLImageElement & HTMLVideoElement>(null)
  const natural = useRef<{ w: number; h: number } | null>(null)
  const drag = useMemo(() => mediaDrag(path, type), [path, type])
  const z = useMediaZoom(path, type)

  const measure = useCallback(() => {
    const b = box.current
    const n = natural.current
    if (b && n) setGeom(path, type, { nw: n.w, nh: n.h, bw: b.clientWidth, bh: b.clientHeight, ...(isVector(path) && { fit: 'width' }) })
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
    if (b) return attachMediaZoom(b, path, type)
  }, [path, type])

  const loaded = (w: number, h: number) => {
    natural.current = { w, h }
    measure()
  }
  const l = z.geom ? layout(z.view, z.geom) : null
  const pannable = z.geom !== null && canPan(z.view, z.geom)
  const style = l ? { left: l.left, top: l.top, width: l.width, height: l.height } : undefined
  const cls = `zoom-content${l ? ' placed' : ''}`
  return (
    <div
      ref={box}
      className={`media zoomable${pannable ? ' pannable' : ''}`}
      onPointerDown={(e) => drag.down(e, pannable, media.current?.getBoundingClientRect().bottom ?? Infinity)}
      onPointerMove={(e) => drag.move(e, (id) => box.current?.setPointerCapture(id))}
      onPointerUp={drag.up}
      onPointerCancel={drag.up}
    >
      {type === 'image' ? (
        <img ref={media} className={cls} src={src} alt={alt} style={style} draggable={false}
          onLoad={(e) => loaded(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />
      ) : (
        <video ref={media} className={cls} src={src} style={style} controls
          onLoadedMetadata={(e) => loaded(e.currentTarget.videoWidth, e.currentTarget.videoHeight)} />
      )}
    </div>
  )
}

export interface ZoomButton {
  label: string
  title: string
  onClick: () => void
  disabled?: boolean
  on?: boolean
  value?: boolean
}

/** The text size controls: smaller, the size (click for the default), larger. */
export function textZoomButtons(fontSize: number): ZoomButton[] {
  const size = clampFont(fontSize)
  return [
    { label: '-', title: 'Smaller text (Cmd--)', disabled: size <= FONT_MIN, onClick: () => stepFontSize(-1) },
    { label: `${size} px`, title: 'Text size: click for the default (Cmd-0)', value: true, onClick: resetFontSize },
    { label: '+', title: 'Larger text (Cmd-+)', disabled: size >= FONT_MAX, onClick: () => stepFontSize(1) },
  ]
}

/** The media zoom controls: out, the percentage (click for 100%), in, Fit, and 100% when the file has a pixel size. */
export function mediaZoomButtons(path: string, type: MediaType, z: MediaZoom): ZoomButton[] {
  const scale = shownScale(z)
  const shown = scale === null ? (z.view.zoom === 'fit' ? 'Fit' : percent(z.view.zoom)) : percent(scale)
  const buttons: ZoomButton[] = [
    { label: '-', title: 'Zoom out (Cmd--)', disabled: scale === null || scale <= ZOOM_MIN, onClick: () => stepMediaZoom(path, type, -1) },
    { label: shown, title: 'Zoom: click for 100% (Cmd-0)', value: true, onClick: () => setMediaZoom(path, type, 1) },
    { label: '+', title: 'Zoom in (Cmd-+)', disabled: scale === null || scale >= ZOOM_MAX, onClick: () => stepMediaZoom(path, type, 1) },
    { label: 'Fit', title: isVector(path) ? 'Fit the width of the pane' : 'Fit the whole file in the pane', on: z.view.zoom === 'fit', onClick: () => setMediaZoom(path, type, 'fit') },
  ]
  if (!z.geom || hasPixels(z.geom))
    buttons.push({ label: '100%', title: '100%: one image pixel per point', on: z.view.zoom === 1, onClick: () => setMediaZoom(path, type, 1) })
  return buttons
}

function Buttons({ buttons, text = false }: { buttons: ZoomButton[]; text?: boolean }) {
  return (
    <span className={`zoom-controls${text ? ' text' : ''}`}>
      {buttons.map((b) => (
        <button key={b.label + b.title} className={b.value ? 'zoom-value' : b.on ? 'on' : undefined} title={b.title}
          disabled={b.disabled} onClick={b.onClick}>
          {b.label}
        </button>
      ))}
    </span>
  )
}

function TextZoomControls() {
  return <Buttons text buttons={textZoomButtons(useSettings().preview.fontSize)} />
}

function MediaZoomControls({ path, type }: { path: string; type: MediaType }) {
  return <Buttons buttons={mediaZoomButtons(path, type, useMediaZoom(path, type))} />
}

/** The preview header's zoom controls: text size for text, a percentage with Fit and 100% for images and video. */
export function ZoomControls({ path, target }: { path: string; target: ZoomTarget | null }) {
  if (target === 'text') return <TextZoomControls />
  if (target) return <MediaZoomControls path={path} type={target} />
  return null
}
