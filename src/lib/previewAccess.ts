import { useEffect, useState } from 'react'
import { api } from './api'

/** The path a preview element names for `path`: the canonical path `allowMedia` returns for media (the asset scope
 *  holds that path only), `path` itself otherwise; null while asking, false when refused. It asks again at each `rev`,
 *  so a symlink pointed elsewhere or a file refused while half-written is named afresh. */
export function useMediaPath(path: string, media: boolean, rev: number): string | false | null {
  const [answer, setAnswer] = useState<{ path: string; named: string | false } | null>(null)
  useEffect(() => {
    if (!media) return
    let live = true
    void mediaPath(path).then((named) => live && setAnswer({ path, named }))
    return () => {
      live = false
    }
  }, [path, media, rev])
  return media ? mediaAnswer(answer, path) : path
}

/** The backend's answer for `path`, or null while it has answered only for another path. */
export const mediaAnswer = (answer: { path: string; named: string | false } | null, path: string) =>
  answer?.path === path ? answer.named : null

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

/** The document the PDF preview frames: a script-free wrapper whose policy comes first and lets its one frame load
 *  `margin-pdf://localhost` addresses only. The PDF frame itself has no sandbox attribute (WebKit shows nothing in a
 *  sandboxed PDF frame); this policy is what stops a link in the PDF loading a web page there. Links inside the
 *  document still work, a link to another shown PDF loads that PDF, and an `about:` link can blank the frame, in which
 *  nothing can run. */
export const pdfWrapper = (src: string) =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src margin-pdf://localhost; script-src 'none'">` +
  `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style>` +
  `<iframe src="${src.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`
