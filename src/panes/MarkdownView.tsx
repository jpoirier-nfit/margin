import { useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { openUrl } from '@tauri-apps/plugin-opener'
import { remoteImageUrl } from '../lib/remoteImage'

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

/** Rendered Markdown. A web link opens in the browser; no link navigates the app window. */
export function MarkdownView({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => (
          <a
            href={href}
            onClick={(e) => {
              e.preventDefault()
              if (href && /^https?:/.test(href)) void openUrl(href)
            }}
          >
            {children}
          </a>
        ),
        img: ({ src, alt, title }) => {
          const url = remoteImageUrl(typeof src === 'string' ? src : undefined)
          return url ? <RemoteImage key={url} url={url} alt={alt} title={title} /> : <img src={src} alt={alt} title={title} />
        },
      }}
    >
      {text}
    </Markdown>
  )
}
