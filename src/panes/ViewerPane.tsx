import hljs from 'highlight.js/lib/common'
import { useEffect, useMemo, useRef, useState } from 'react'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { api, type Entry, type TextFile } from '../lib/api'
import { dropLinkRequests } from '../lib/followLink'
import { canHighlight, displayedText, extOf, formatSize, isNote, isPdfDump, kindOf, parseCsv } from '../lib/fileKind'
import { setEditPath, setJumpTo, togglePin, useApp } from '../lib/store'
import { PinBar } from '../PinBar'
import { scaleSavedScrolls, useTabScroll, ViewerTabs } from '../ViewerTabs'
import { keepMediaZoom, mediaZoomKeep } from '../lib/previewZoom'
import { checkPdf, pdfFrameLeft, useMediaPath, type PdfCheck } from '../lib/previewAccess'
import { GitTabs, useDiffShown } from './DiffView'
import { MarkdownView } from './MarkdownView'
import { NoteEditor } from './NoteEditor'
import { previewZoomKey, TextZoom, useKeepReadingPosition, useTextZoomWheel, viewerZoomTarget, ZoomControls, ZoomMedia } from './PreviewZoom'

const MAX_TEXT = 2 * 1024 * 1024
const LANG: Record<string, string> = {
  sh: 'bash', zsh: 'bash', tsx: 'typescript', ts: 'typescript', jsx: 'javascript', mjs: 'javascript',
  cjs: 'javascript', yml: 'yaml', rs: 'rust', py: 'python', rb: 'ruby', htm: 'xml', html: 'xml',
  toml: 'ini', tf: 'ini', tfvars: 'ini', hcl: 'ini', conf: 'ini', cfg: 'ini', env: 'bash',
  dockerfile: 'dockerfile', makefile: 'makefile', jsonc: 'json', json5: 'json', ipynb: 'json',
  kt: 'kotlin', cs: 'csharp', h: 'c', hpp: 'cpp', patch: 'diff',
}

/** `fileLines` says the text shown is the file's own text line for line (not pretty-printed): only then can a selection
 *  in it report line numbers (`data-file-lines`, read by `selectionDom.ts`). */
function Code({ text, path, fileLines = true }: { text: string; path: string; fileLines?: boolean }) {
  const html = useMemo(() => {
    if (!canHighlight(text.length)) return null
    const ext = extOf(path).replace(/^\./, '')
    const lang = LANG[ext] ?? ext
    if (hljs.getLanguage(lang)) return hljs.highlight(text, { language: lang }).value
    if (text.length < 200_000) return hljs.highlightAuto(text).value
    return null
  }, [text, path])
  const lines = text.split('\n').length
  const { jumpTo } = useApp()
  const ref = useRef<HTMLDivElement>(null)
  const [flash, setFlash] = useState<{ top: number; height: number } | null>(null)
  useEffect(() => {
    if (jumpTo?.path !== path || !ref.current) return
    const style = getComputedStyle(ref.current.querySelector('.src') ?? ref.current)
    const height = parseFloat(style.lineHeight) || 18
    const top = (parseFloat(style.paddingTop) || 8) + (jumpTo.line - 1) * height
    const scroller = ref.current.closest('.viewer-body')
    if (scroller) scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 3)
    setFlash({ top, height })
    setJumpTo(null)
  }, [jumpTo, path, html])
  useEffect(() => {
    if (!flash) return
    const id = setTimeout(() => setFlash(null), 1600)
    return () => clearTimeout(id)
  }, [flash])
  return (
    <div className="code" ref={ref}>
      {flash && <div className="jump-line" style={flash} />}
      <pre className="gutter">{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
      {html === null ? (
        <pre className="src" data-file-lines={fileLines || undefined}>{text}</pre>
      ) : (
        <pre className="src hljs" data-file-lines={fileLines || undefined} dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  )
}

function Csv({ text, delimiter }: { text: string; delimiter: string }) {
  const rows = useMemo(() => parseCsv(text, delimiter).slice(0, 1001), [text, delimiter])
  const [head, ...body] = rows
  return (
    <table className="csv">
      <thead>
        <tr>{head?.map((c, i) => <th key={i}>{c}</th>)}</tr>
      </thead>
      <tbody>
        {body.map((r, i) => (
          <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
        ))}
      </tbody>
    </table>
  )
}

function TextBody({ path, kind, rev }: { path: string; kind: ReturnType<typeof kindOf>; rev: number }) {
  const [file, setFile] = useState<TextFile | null>(null)
  const [hex, setHex] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [raw, setRaw] = useState(false)
  const { jumpTo, anchorTo, root } = useApp()
  useEffect(() => {
    if (jumpTo?.path === path) setRaw(true)
  }, [jumpTo, path])
  // Runs after the preview's own effect, which takes a heading request it can show.
  useEffect(() => {
    if (err !== null || file?.binary) return dropLinkRequests(path, { line: false, heading: false })
    if (file) dropLinkRequests(path, { line: kind !== 'csv', heading: kind === 'markdown' && !raw })
  }, [err, file, raw, kind, path, jumpTo, anchorTo])

  useEffect(() => {
    let live = true
    setErr(null)
    setHex(null)
    api
      .readText(path, MAX_TEXT)
      .then(async (f) => {
        if (!live) return
        setFile(f)
        if (f.binary) setHex(await api.readHex(path, 64 * 1024))
      })
      .catch((e) => live && setErr(String(e)))
    return () => {
      live = false
    }
  }, [path, rev])

  if (err) return <div className="empty">{err}</div>
  if (!file) return <div className="empty">Loading…</div>
  if (file.binary)
    return (
      <>
        <div className="note">Binary file, {formatSize(file.size)}. Showing the first 64 KB as hex.</div>
        <pre className="hex">{hex}</pre>
      </>
    )
  const note = file.truncated && (
    <div className="note">Showing the first {formatSize(MAX_TEXT)} of {formatSize(file.size)}.</div>
  )
  if (kind === 'markdown')
    return (
      <>
        {note}
        <div className="subbar">
          <button onClick={() => setRaw(!raw)}>{raw ? 'Rendered' : 'Source'}</button>
        </div>
        {raw ? (
          <Code text={file.content} path={path} />
        ) : (
          <MarkdownView text={file.content} path={path} root={root} />
        )}
      </>
    )
  if (kind === 'csv')
    return (
      <>
        {note}
        <Csv text={file.content} delimiter={extOf(path) === 'tsv' ? '\t' : ','} />
      </>
    )
  const { text, fileLines } = displayedText(kind, file.content, file.truncated)
  return (
    <>
      {note}
      <Code text={text} path={path} fileLines={fileLines} />
    </>
  )
}

/** The PDF frame's address: `margin-pdf:`, never the asset protocol (see `preview.rs`). */
export const pdfFrameSrc = (path: string, rev: number) => `${api.pdfUrl(path)}?v=${rev}`

/** Frames the file only once its first bytes say it is a PDF; anything else shows as text. The frame's scheme checks
 *  the bytes again as it serves them. */
function PdfBody({ path, rev, zoom }: { path: string; rev: number; zoom: boolean }) {
  const [check, setCheck] = useState<PdfCheck | null>(null)
  useEffect(() => {
    let live = true
    setCheck(null)
    checkPdf(path, isPdfDump)
      .then((c) => live && setCheck(c))
      .catch(() => live && setCheck({ kind: 'text' }))
    return () => {
      live = false
    }
  }, [path, rev])
  if (check === null) return <div className="empty">Loading…</div>
  if (check.kind === 'pdf') return <PdfFrame src={pdfFrameSrc(check.named, rev)} title={path} />
  if (check.kind === 'refused') return <div className="empty">This PDF cannot be shown: {check.reason}</div>
  return (
    <>
      <div className="note">This file is named .pdf but is not a PDF, so it is shown as text.</div>
      {zoom ? (
        <TextZoom>
          <TextBody path={path} kind="text" rev={rev} />
        </TextZoom>
      ) : (
        <TextBody path={path} kind="text" rev={rev} />
      )}
    </>
  )
}

/** The PDF frame. It has no sandbox (WebKit shows nothing in a sandboxed PDF frame), so a link clicked in the PDF
 *  is not followed: the frame goes back to the PDF. */
function PdfFrame({ src, title }: { src: string; title: string }) {
  const loads = useRef(0)
  const [gen, setGen] = useState(0)
  const [left, setLeft] = useState(false)
  const onLoad = () => {
    loads.current += 1
    if (!pdfFrameLeft(loads.current)) return
    loads.current = 0
    setLeft(true)
    setGen((g) => g + 1)
  }
  return (
    <>
      {left && <div className="note">Margin does not follow links inside a PDF.</div>}
      <iframe key={gen} className="pdf" src={src} title={title} onLoad={onLoad} />
    </>
  )
}

/** The file's preview. With `zoom`, images and video zoom and text takes the preview font size. */
export function Body({ path, rev, zoom = false }: { path: string; rev: number; zoom?: boolean }) {
  const kind = kindOf(path)
  const named = useMediaPath(path, kind === 'image' || kind === 'video' || kind === 'audio')
  if (named === null) return <div className="empty">Loading…</div>
  if (named === false) return <div className="empty">This file cannot be shown.</div>
  const src = `${api.assetUrl(named)}?v=${rev}`
  if (zoom && (kind === 'image' || kind === 'video')) return <ZoomMedia path={path} src={src} type={kind} />
  switch (kind) {
    case 'image':
      return (
        <div className="media">
          <img src={src} alt={path} />
        </div>
      )
    case 'video':
      return (
        <div className="media">
          <video src={src} controls />
        </div>
      )
    case 'audio':
      return (
        <div className="media">
          <audio src={src} controls />
        </div>
      )
    case 'pdf':
      return <PdfBody path={path} rev={rev} zoom={zoom} />
    default:
      return zoom ? (
        <TextZoom>
          <TextBody path={path} kind={kind} rev={rev} />
        </TextZoom>
      ) : (
        <TextBody path={path} kind={kind} rev={rev} />
      )
  }
}

export function ViewerPane() {
  const app = useApp()
  const path = app.selected
  const [meta, setMeta] = useState<Entry | null>(null)
  const [rev, setRev] = useState(0)
  const scroll = useTabScroll(path)
  const editing = path !== null && app.editPath === path && app.root !== null
  const zoomTarget = viewerZoomTarget(path, editing, useDiffShown(path))
  useTextZoomWheel(scroll.ref, zoomTarget === 'text')
  const open = app.tabs.tabs.map((t) => t.path).join('\n')
  useEffect(() => keepMediaZoom(mediaZoomKeep(open.split('\n'), path)), [open, path])
  useKeepReadingPosition(scroll.ref, (ratio) => scaleSavedScrolls(ratio, path))

  useEffect(() => {
    if (path && app.changed.includes(path)) setRev((r) => r + 1)
  }, [app.tick]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setMeta(null)
    if (path) api.stat(path).then(setMeta).catch(() => setMeta(null))
  }, [path, rev])

  if (!path)
    return (
      <div className="viewer">
        <PinBar />
        <ViewerTabs />
        <div className="empty">Pick a file from the tree or the recent list.</div>
      </div>
    )
  return (
    <div className="viewer" onKeyDown={(e) => previewZoomKey(e.nativeEvent, path, zoomTarget) && e.preventDefault()}>
      <PinBar />
      <ViewerTabs />
      <div className="viewer-head">
        <div className="viewer-title">
          <div className="viewer-name">
            <strong>{path.split('/').pop()}</strong>
            {editing && <span className="editing-pill" title="This note is open in the editor">Editing</span>}
          </div>
          <span className="dim ellipsis">{path}</span>
        </div>
        <span className="dim">{meta && formatSize(meta.size)}</span>
        <ZoomControls path={path} target={zoomTarget} />
        {isNote(path) && (
          <button className={editing ? 'on' : ''} onClick={() => setEditPath(editing ? null : path)}>
            {editing ? 'Done' : 'Edit note'}
          </button>
        )}
        <button onClick={() => togglePin(path)}>{app.pinned.includes(path) ? 'Unpin' : 'Pin'}</button>
        <button onClick={() => navigator.clipboard.writeText(path)}>Copy path</button>
        <button onClick={() => revealItemInDir(path)}>Reveal</button>
      </div>
      <div className="viewer-body" ref={scroll.ref} onScroll={scroll.onScroll} data-sel-path={path} tabIndex={-1}>
        {editing && app.root ? (
          <NoteEditor key={path} root={app.root} path={path} rev={rev} />
        ) : (
          <GitTabs path={path} rev={rev}>
            <Body key={path} path={path} rev={rev} zoom />
          </GitTabs>
        )}
      </div>
    </div>
  )
}
