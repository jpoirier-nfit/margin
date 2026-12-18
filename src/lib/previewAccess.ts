import { useEffect, useState } from 'react'
import { api } from './api'

/** The path a preview element names for `path`: the canonical path `allowMedia` returns for media (the asset scope
 *  holds that path only), `path` itself otherwise; null while asking, false when refused. */
export function useMediaPath(path: string, media: boolean): string | false | null {
  const [answer, setAnswer] = useState<{ path: string; named: string | false } | null>(null)
  useEffect(() => {
    if (!media) return
    let live = true
    void mediaPath(path).then((named) => live && setAnswer({ path, named }))
    return () => {
      live = false
    }
  }, [path, media])
  if (!media) return path
  return answer?.path === path ? answer.named : null
}

/** The canonical path `allowMedia` returns for `path`, or false when the backend refuses it. */
export const mediaPath = (path: string): Promise<string | false> => api.allowMedia(path).catch(() => false)

export type PdfCheck = { kind: 'pdf'; src: string } | { kind: 'text' } | { kind: 'refused'; reason: string }

/** The PDF frame's address: `margin-pdf:`, never the asset protocol (see `preview.rs`). */
export const pdfFrameSrc = (path: string, rev: number) => `${api.pdfUrl(path)}?v=${rev}`

/** What the PDF preview shows: the frame (once `allowPdf` has let it, at the canonical path it returns) when the file
 *  starts with `%PDF-`, text otherwise. */
export async function checkPdf(path: string, rev: number, isPdf: (dump: string) => boolean): Promise<PdfCheck> {
  if (!isPdf(await api.readHex(path, 5))) return { kind: 'text' }
  try {
    return { kind: 'pdf', src: pdfFrameSrc(await api.allowPdf(path), rev) }
  } catch (e) {
    return { kind: 'refused', reason: String(e) }
  }
}

/** A PDF frame's load event: the first is the PDF; any later one means a link in it took the frame elsewhere, and the
 *  preview puts the PDF back. */
export const pdfFrameLeft = (loads: number) => loads > 1
