import { useEffect, useState } from 'react'
import { api } from './api'

/** The path a preview element names for `path`: the canonical path `allowMedia` returns for media (the asset scope
 *  holds that path only), `path` itself otherwise; null while asking, false when refused. */
export function useMediaPath(path: string, media: boolean): string | false | null {
  const [answer, setAnswer] = useState<{ path: string; named: string | false } | null>(null)
  useEffect(() => {
    if (!media) return
    let live = true
    api
      .allowMedia(path)
      .then((named) => live && setAnswer({ path, named }))
      .catch(() => live && setAnswer({ path, named: false }))
    return () => {
      live = false
    }
  }, [path, media])
  if (!media) return path
  return answer?.path === path ? answer.named : null
}

export type PdfCheck = { kind: 'pdf'; named: string } | { kind: 'text' } | { kind: 'refused'; reason: string }

/** What the PDF preview shows: the frame (once `allowPdf` has let it, at the canonical path it returns) when the file
 *  starts with `%PDF-`, text otherwise. */
export async function checkPdf(path: string, isPdf: (dump: string) => boolean): Promise<PdfCheck> {
  if (!isPdf(await api.readHex(path, 5))) return { kind: 'text' }
  try {
    return { kind: 'pdf', named: await api.allowPdf(path) }
  } catch (e) {
    return { kind: 'refused', reason: String(e) }
  }
}

/** A PDF frame's load event: the first is the PDF; any later one means a link in it took the frame elsewhere, and the
 *  preview puts the PDF back. */
export const pdfFrameLeft = (loads: number) => loads > 1
