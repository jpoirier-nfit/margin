import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import Markdown, { defaultUrlTransform, type UrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { followLink, takePendingHeading } from '../lib/followLink'
import { FOOTNOTE_ID_PREFIX, rehypeHeadingIds } from '../lib/headings'
import { resolveLink, shownPath, type LinkTarget } from '../lib/mdLinks'
import { localImageUrl } from '../lib/localImage'
import { remoteImageUrl } from '../lib/remoteImage'
import { useApp } from '../lib/store'

/** A web image stays a placeholder until clicked, so opening a file never contacts its image hosts. */
function RemoteImage({ url, alt, title }: { url: string; alt?: string; title?: string }) {
  const [load, setLoad] = useState(false)
  if (load) return <img src={url} alt={alt} title={title} referrerPolicy="no-referrer" />
  return (
    <button type="button" className="remote-image" title={url} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setLoad(true) }}>
      Remote image blocked - click to load{alt ? `: ${alt}` : ''}
    </button>
  )
}

/** An image on disk: its src resolves against the viewed file and loads through the asset protocol only when
 *  `localImageUrl` allows it; until then, and when refused, the img has no src (alt text only). */
function LocalImage({ src, from, root, alt, title }: { src?: string; from: string | null; root: string | null; alt?: string; title?: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setUrl(null)
    void localImageUrl(src, from, root).then((u) => { if (live) setUrl(u) })
    return () => { live = false }
  }, [src, from, root])
  return url ? <img src={url} alt={alt} title={title} /> : <img alt={alt} title={title} />
}

/** The default URL safety, except that a link may keep a `file:` href for `resolveLink` to check; an image never
 *  keeps one. */
const urlTransform: UrlTransform = (url, key) => (key === 'href' && /^file:/i.test(url) ? url : defaultUrlTransform(url))

function linkTitle(target: LinkTarget, root: string | null, href: string | undefined): string | undefined {
  if (target.kind === 'heading') return `#${target.fragment}`
  if (target.kind !== 'file') return href
  const at = target.line !== null ? `, line ${target.line}` : target.heading !== null ? `#${target.heading}` : ''
  return shownPath(root, target.path) + at
}

export interface LinkProps {
  href?: string
  /** Kept only for a footnote reference (`footnote-fnref-1`), which its back link points at. */
  id?: string
  children?: ReactNode
  /** The viewed file, or null when unknown. */
  from: string | null
  root: string | null
  container: RefObject<HTMLElement | null>
}

/**
 * One link. Only a web link keeps its href, and it opens in the browser. Every other link has no href, so neither a
 * middle click nor the context menu can point the app window at it: a file or heading link follows on a click or
 * Enter inside the app, modifier keys or not, and any other link does nothing. The tooltip shows the href or the
 * resolved path, as text.
 */
export function MdLink({ href, id, children, from, root, container }: LinkProps) {
  const target = resolveLink(href, from)
  const title = linkTitle(target, root, href) || undefined
  const ownId = id?.startsWith(FOOTNOTE_ID_PREFIX) ? id : undefined
  if (target.kind === 'file' || target.kind === 'heading' || target.kind === 'no-base') {
    const follow = () => followLink(target, container.current)
    return (
      <a
        className="md-link"
        id={ownId}
        role="link"
        tabIndex={0}
        title={title}
        onClick={(e) => {
          e.preventDefault()
          follow()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          follow()
        }}
      >
        {children}
      </a>
    )
  }
  if (target.kind === 'web')
    return (
      <a
        href={target.url}
        id={ownId}
        title={title}
        onClick={(e) => {
          e.preventDefault()
          followLink(target, null)
        }}
      >
        {children}
      </a>
    )
  return <a className="md-link-none" id={ownId} title={title}>{children}</a>
}

function PendingHeading({ path, container }: { path: string | null; container: RefObject<HTMLElement | null> }) {
  const { anchorTo } = useApp()
  useEffect(() => takePendingHeading(anchorTo, path, container.current), [anchorTo, path, container])
  return null
}

type HastChild = { type: string; tagName?: string; value?: string }

/** True when a paragraph holds one image and nothing else but whitespace: it renders as a centred figure line.
 *  An image beside text stays inline and keeps its layout. */
export function isLoneImage(node: { children?: HastChild[] } | undefined): boolean {
  const kids = (node?.children ?? []).filter((c) => !(c.type === 'text' && !(c.value ?? '').trim()))
  return kids.length === 1 && kids[0].type === 'element' && kids[0].tagName === 'img'
}

/**
 * Rendered Markdown in its `.markdown` box. `path` is the file shown (null when unknown) and `root` the open folder:
 * relative links resolve against the file's folder and open only through `openFile` after the root check in
 * `followLink.ts`. Headings get `user-content-` ids.
 */
export function MarkdownView({ text, path, root, className = 'markdown' }: { text: string; path: string | null; root: string | null; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const body = useMemo(() => (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHeadingIds]}
      remarkRehypeOptions={{ clobberPrefix: FOOTNOTE_ID_PREFIX }}
      urlTransform={urlTransform}
      components={{
        p: ({ node, children }) => isLoneImage(node as { children?: HastChild[] } | undefined)
          ? <p className="md-figure">{children}</p>
          : <p>{children}</p>,
        a: ({ href, id, children }) => <MdLink href={href} id={id} from={path} root={root} container={box}>{children}</MdLink>,
        img: ({ src, alt, title }) => {
          const url = remoteImageUrl(typeof src === 'string' ? src : undefined)
          if (url) return <RemoteImage key={url} url={url} alt={alt} title={title} />
          return <LocalImage src={typeof src === 'string' ? src : undefined} from={path} root={root} alt={alt} title={title} />
        },
      }}
    >
      {text}
    </Markdown>
  ), [text, path, root])
  return (
    <div className={className} ref={box}>
      {body}
      <PendingHeading path={path} container={box} />
    </div>
  )
}
