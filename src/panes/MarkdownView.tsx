import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { openUrl } from '@tauri-apps/plugin-opener'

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
      }}
    >
      {text}
    </Markdown>
  )
}
