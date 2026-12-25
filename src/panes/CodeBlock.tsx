import { useEffect, useRef, useState, type ComponentProps } from 'react'

const NOTE_MS = 1500

/** Copies `text`, and nothing else, as plain text. */
export function CopyButton({ text }: { text: string }) {
  const [note, setNote] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const copy = async () => {
    let result = 'Copied'
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      result = 'Could not copy'
    }
    if (timer.current) clearTimeout(timer.current)
    setNote(result)
    timer.current = setTimeout(() => setNote(null), NOTE_MS)
  }

  return <button type="button" className={note ? 'copy-code noted' : 'copy-code'} onClick={() => void copy()}>{note ?? 'Copy'}</button>
}

/** A rendered code block with its copy button. The button sits beside the `pre`, not in it, so it neither scrolls with
 *  the code nor counts as its text. `text` is the parsed block's text; the line end the renderer adds is not copied. */
export function CodeBlock({ text, ...pre }: ComponentProps<'pre'> & { text: string }) {
  return (
    <div className="code-block">
      <pre {...pre} />
      <CopyButton text={text.replace(/\n$/, '')} />
    </div>
  )
}
