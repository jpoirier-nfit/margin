import hljs from 'highlight.js/lib/common'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { api, type Entry, type TextFile } from '../lib/api'
import { dropLinkRequests } from '../lib/followLink'
import { canHighlight, displayedText, extOf, formatSize, isNote, isPdfDump, isVector, kindOf, parseCsv } from '../lib/fileKind'
import { useFileRev } from '../lib/fileRev'
import { bindLabel, isBind, isControl, isTextEntry } from '../lib/keys'
import { changeLines, useSinceLook, type LookChanges } from '../lib/lastLook'
import { showChange } from '../lib/lineMarkerDom'
import type { Highlight } from '../lib/paneControl'
import { getSettings } from '../lib/settingsStore'
import { setEditPath, setJumpTo, togglePin, useApp } from '../lib/store'
import { viewerSwipes } from '../lib/swipePanes'
import { PinBar } from '../PinBar'
import { scaleSavedScrolls, useTabScroll, ViewerTabs } from '../ViewerTabs'
import { keepMediaZoom, mediaZoomKeep } from '../lib/previewZoom'
import { checkPdf, pdfWrapper, useMediaPath, type PdfCheck } from '../lib/previewAccess'
import { GitTabs, useDiffShown } from './DiffView'
import { FindBar, isFindKey } from './FindBar'
import { SinceMarks, SourceLineMark } from './LineMark'
import { MarkdownView } from './MarkdownView'
import { NoteEditor } from './NoteEditor'
import { PreviewPath } from './PreviewPath'
import { previewZoomKey, TextZoom, useKeepReadingPosition, useTextZoomWheel, viewerZoomTarget, ZoomControls, ZoomMedia } from './PreviewZoom'
import { Swipes } from './SwipeLabel'

const MAX_TEXT = 2 * 1024 * 1024
const LANG: Record<string, string> = {
  sh: 'bash', zsh: 'bash', tsx: 'typescript', ts: 'typescript', jsx: 'javascript', mjs: 'javascript',
  cjs: 'javascript', yml: 'yaml', rs: 'rust', py: 'python', rb: 'ruby', htm: 'xml', html: 'xml',
  toml: 'ini', tf: 'ini', tfvars: 'ini', hcl: 'ini', conf: 'ini', cfg: 'ini', env: 'bash',
  dockerfile: 'dockerfile', makefile: 'makefile', jsonc: 'json', json5: 'json', ipynb: 'json',
  kt: 'kotlin', cs: 'csharp', h: 'c', hpp: 'cpp', patch: 'diff',
}

/** `fileLines` says the text shown is the file's own text line for line (not pretty-printed): only then can a selection
 *  in it report line numbers (`data-file-lines`, read by `selectionDom.ts`). `since` marks the lines of `text` that
 *  changed since the owner last looked. */
export function Code({ text, path, fileLines = true, since }: { text: string; path: string; fileLines?: boolean; since?: LookChanges | null }) {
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
      {since && <SinceMarks since={since} />}
      {flash && <div className="jump-line" style={flash} />}
      {fileLines && <SourceLineMark path={path} lines={lines} />}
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

/** Called with the text each time the body loads it; the AI's split pane builds its line model from it. */
export type OnText = (file: TextFile) => void

function TextBody({ path, kind, rev, onText, highlights }: { path: string; kind: ReturnType<typeof kindOf>; rev: number; onText?: OnText; highlights?: readonly Highlight[] }) {
  const [file, setFile] = useState<TextFile | null>(null)
  const [hex, setHex] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [raw, setRaw] = useState(false)
  const { jumpTo, anchorTo, root, selected } = useApp()
  const [since, looked, markSeen] = useSinceLook(path)
  // The clear key works on the file of the pane that has focus, else on the selected one.
  useEffect(() => {
    if (!since) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || !isBind(e, getSettings().keybinds.clearMarks) || isTextEntry(e.target)) return
      if (e.key === ' ' && isControl(e.target)) return
      const pane = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[data-sel-path]') : null
      if ((pane?.dataset.selPath ?? selected) !== path) return
      e.preventDefault()
      markSeen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [since, path, selected])
  // The change the chip went to last. The next click goes to the one after it, and from the last to the first.
  const at = useRef(0)
  useEffect(() => {
    if (!since) at.current = 0
  }, [since])
  const changes = since ? changeLines(since) : []
  const nextChange = (chip: HTMLElement) => {
    at.current = changes.find((line) => line > at.current) ?? changes[0]
    const box = chip.closest('.since-note')?.parentElement
    if (box) showChange(box, at.current)
  }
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
        looked(f.binary ? null : displayedText(kind, f.content, f.truncated).text)
        onText?.(f)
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
  const note = (
    <>
      {file.truncated && <div className="note">Showing the first {formatSize(MAX_TEXT)} of {formatSize(file.size)}.</div>}
      {since && (
        <div className="note since-note">
          Changed since you last looked: <span className="plus">+{since.added}</span> <span className="minus">{'\u2212'}{since.removed}</span> lines{' '}
          {since.mostlyNew ? (
            <span className="since-chip">Mostly new</span>
          ) : (
            // A table has no marks to go to.
            kind !== 'csv' && (
              <button className="since-chip" title="Go to the next change" onClick={(e) => nextChange(e.currentTarget)}>
                {`${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`}
              </button>
            )
          )}{' '}
          <button title={`Clear the marks (${bindLabel(getSettings().keybinds.clearMarks)})`} onClick={markSeen}>Seen</button>
        </div>
      )}
    </>
  )
  if (kind === 'markdown')
    return (
      <>
        {note}
        <div className="subbar">
          <button onClick={() => setRaw(!raw)}>{raw ? 'Rendered' : 'Source'}</button>
        </div>
        {raw ? (
          <Code text={file.content} path={path} since={since} />
        ) : (
          <MarkdownView text={file.content} path={path} root={root} lineMarks since={since} highlights={highlights} />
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
      <Code text={text} path={path} fileLines={fileLines} since={since} />
    </>
  )
}

/** Frames the file only once its first bytes say it is a PDF (then `onMedia`); anything else shows as text. The frame's
 *  scheme checks the bytes again as it serves them. */
function PdfBody({ path, rev, zoom, onText, onMedia }: { path: string; rev: number; zoom: boolean; onText?: OnText; onMedia?: () => void }) {
  const [check, setCheck] = useState<PdfCheck | null>(null)
  const framed = check?.kind === 'pdf'
  useEffect(() => {
    if (framed) onMedia?.()
  }, [framed, onMedia])
  useEffect(() => {
    let live = true
    setCheck(null)
    checkPdf(path, rev, isPdfDump)
      .then((c) => live && setCheck(c))
      .catch(() => live && setCheck({ kind: 'text' }))
    return () => {
      live = false
    }
  }, [path, rev])
  if (check === null) return <div className="empty">Loading…</div>
  if (check.kind === 'pdf') return <iframe className="pdf" srcDoc={pdfWrapper(check.src)} title={path} />
  if (check.kind === 'refused') return <div className="empty">This PDF cannot be shown: {check.reason}</div>
  return (
    <>
      <div className="note">This file is named .pdf but is not a PDF, so it is shown as text.</div>
      {zoom ? (
        <TextZoom>
          <TextBody path={path} kind="text" rev={rev} onText={onText} />
        </TextZoom>
      ) : (
        <TextBody path={path} kind="text" rev={rev} onText={onText} />
      )}
    </>
  )
}

/** The file's preview. With `zoom`, images and video zoom and text takes the preview font size. `onText` gets each text
 *  load and `onMedia` a framed PDF, which loads no text. `opened` is when the file was opened here: `rev` does not count
 *  changes made while another file was shown, and WebKit may still hold the old picture for an address used before.
 *  `zoomId` zooms a picture under that name instead of its path: an SVG in a split pane. `highlights` are the AI's, drawn
 *  here on rendered Markdown only; `PaneOverlay.tsx` draws them over a source view. */
export function Body({ path, rev, opened, zoom = false, zoomId, onText, onMedia, highlights }: { path: string; rev: number; opened?: number; zoom?: boolean; zoomId?: string; onText?: OnText; onMedia?: () => void; highlights?: readonly Highlight[] }) {
  const kind = kindOf(path)
  const named = useMediaPath(path, kind === 'image' || kind === 'video' || kind === 'audio', rev)
  if (named === null) return <div className="empty">Loading…</div>
  if (named === false) return <div className="empty">This file cannot be shown.</div>
  const src = `${api.assetUrl(named)}?v=${opened ? `${opened}-` : ''}${rev}`
  if (zoomId && kind === 'image') return <ZoomMedia path={zoomId} src={src} type={kind} alt={path} />
  if (zoom && (kind === 'image' || kind === 'video')) return <ZoomMedia path={path} src={src} type={kind} />
  switch (kind) {
    case 'image':
      return (
        <div className="media">
          <img className={isVector(path) ? 'vector' : undefined} src={src} alt={path} />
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
      return <PdfBody path={path} rev={rev} zoom={zoom} onText={onText} onMedia={onMedia} />
    default:
      return zoom ? (
        <TextZoom>
          <TextBody path={path} kind={kind} rev={rev} onText={onText} highlights={highlights} />
        </TextZoom>
      ) : (
        <TextBody path={path} kind={kind} rev={rev} onText={onText} highlights={highlights} />
      )
  }
}

export function ViewerPane() {
  const app = useApp()
  const path = app.selected
  const [meta, setMeta] = useState<Entry | null>(null)
  const rev = useFileRev(path, app.tick, app.changed)
  const opened = useMemo(() => Date.now(), [path])
  const scroll = useTabScroll(path)
  const editing = path !== null && app.editPath === path && app.root !== null
  const zoomTarget = viewerZoomTarget(path, editing, useDiffShown(path))
  useTextZoomWheel(scroll.ref, zoomTarget === 'text')
  const open = app.tabs.tabs.map((t) => t.path).join('\n')
  useEffect(() => keepMediaZoom(mediaZoomKeep(open.split('\n'), path)), [open, path])
  useKeepReadingPosition(scroll.ref, (ratio) => scaleSavedScrolls(ratio, path))

  useEffect(() => {
    setMeta(null)
    if (path) api.stat(path).then(setMeta).catch(() => setMeta(null))
  }, [path, rev])

  // Find covers one file: another file or the note editor closes it. 0 is closed; each Cmd-F counts up.
  const [find, setFind] = useState(0)
  useEffect(() => setFind(0), [path, editing])
  const closeFind = () => {
    setFind(0)
    scroll.ref.current?.focus({ preventScroll: true })
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (!path) return
    if (!editing && isFindKey(e.nativeEvent)) setFind((n) => n + 1)
    else if (find > 0 && e.key === 'Escape' && !e.defaultPrevented) closeFind()
    else if (!previewZoomKey(e.nativeEvent, path, zoomTarget)) return
    e.preventDefault()
  }

  if (!path)
    return (
      <div className="viewer">
        <PinBar />
        <ViewerTabs />
        <div className="empty">Pick a file from the tree or the recent list.</div>
      </div>
    )
  return (
    <div className="viewer" onKeyDown={onKeyDown}>
      <PinBar />
      <ViewerTabs />
      <div className="viewer-head">
        <div className="viewer-title">
          <div className="viewer-name">
            <strong>{path.split('/').pop()}</strong>
            {editing && <span className="editing-pill" title="This note is open in the editor">Editing</span>}
          </div>
          <PreviewPath path={path} root={app.root} />
        </div>
        <span className="dim head-size">{meta && formatSize(meta.size)}</span>
        <ZoomControls path={path} target={zoomTarget} />
        {isNote(path) && (
          <button className={editing ? 'on' : ''} onClick={() => setEditPath(editing ? null : path)}>
            {editing ? 'Done' : 'Edit note'}
          </button>
        )}
        <button onClick={() => togglePin(path)}>{app.pinned.includes(path) ? 'Unpin' : 'Pin'}</button>
        <button className="head-copy" onClick={() => navigator.clipboard.writeText(path)}>Copy path</button>
        <button className="head-reveal" onClick={() => revealItemInDir(path)}>Reveal</button>
      </div>
      {find > 0 && !editing && <FindBar key={path} body={scroll.ref} focus={find} onClose={closeFind} />}
      <Swipes body={scroll.ref} pane={viewerSwipes} />
      <div className="viewer-body" ref={scroll.ref} onScroll={scroll.onScroll} data-sel-path={path} tabIndex={-1}>
        {editing && app.root ? (
          <NoteEditor key={path} root={app.root} path={path} rev={rev} />
        ) : (
          <GitTabs path={path} rev={rev}>
            <Body key={path} path={path} rev={rev} opened={opened} zoom />
          </GitTabs>
        )}
      </div>
    </div>
  )
}
