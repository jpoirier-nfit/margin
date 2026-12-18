import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import Markdown, { defaultUrlTransform, type UrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { followLink, takePendingHeading } from '../lib/followLink'
import { rehypeHeadingIds } from '../lib/headings'
import { resolveLink, shownPath, type LinkTarget } from '../lib/mdLinks'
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

/** The default URL safety, except that a link may keep a `file:` href for `resolveLink` to check. */
const urlTransform: UrlTransform = (url, key) => (key === 'href' && /^file:/i.test(url) ? url : defaultUrlTransform(url))

function linkTitle(target: LinkTarget, root: string | null, href: string | undefined): string | undefined {
  if (target.kind === 'heading') return `#${target.fragment}`
  if (target.kind !== 'file') return href
  const at = target.line !== null ? `, line ${target.line}` : target.heading !== null ? `#${target.heading}` : ''
  return shownPath(root, target.path) + at
}

export interface LinkProps {
  href?: string
  children?: ReactNode
  /** The viewed file, or null when unknown. */
  from: string | null
  root: string | null
  container: RefObject<HTMLElement | null>
}

/**
 * One link. A web link keeps its href and opens in the browser. A file or heading link has no href, so neither a
 * middle click nor the context menu can point the app window at it; a click or Enter follows it inside the app,
 * modifier keys or not. Any other link does nothing. The tooltip shows the href or the resolved path, as text.
 */
export function MdLink({ href, children, from, root, container }: LinkProps) {
  const target = resolveLink(href, from)
  const title = linkTitle(target, root, href)
  if (target.kind === 'file' || target.kind === 'heading' || target.kind === 'no-base') {
    const follow = () => followLink(target, container.current)
    return (
      <a
        className="md-link"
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
  return (
    <a
      href={href}
      title={title}
      onClick={(e) => {
        e.preventDefault()
        followLink(target, null)
      }}
    >
      {children}
    </a>
  )
}

function PendingHeading({ path, container }: { path: string | null; container: RefObject<HTMLElement | null> }) {
  const { anchorTo } = useApp()
  useEffect(() => takePendingHeading(anchorTo, path, container.current), [anchorTo, path, container])
  return null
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
      urlTransform={urlTransform}
      components={{
        a: ({ href, children }) => <MdLink href={href} from={path} root={root} container={box}>{children}</MdLink>,
        img: ({ src, alt, title }) => {
          const url = remoteImageUrl(typeof src === 'string' ? src : undefined)
          return url ? <RemoteImage key={url} url={url} alt={alt} title={title} /> : <img src={src} alt={alt} title={title} />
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
