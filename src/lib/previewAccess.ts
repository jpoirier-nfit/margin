import { useEffect, useState } from 'react'
import { api } from './api'

/** Whether the asset protocol may serve `path` yet: null while asking, false when refused. */
export function useMediaAllowed(path: string, media: boolean): boolean | null {
  const [answer, setAnswer] = useState<{ path: string; ok: boolean } | null>(null)
  useEffect(() => {
    if (!media) return
    let live = true
    api
      .allowMedia(path)
      .then(() => live && setAnswer({ path, ok: true }))
      .catch(() => live && setAnswer({ path, ok: false }))
    return () => {
      live = false
    }
  }, [path, media])
  if (!media) return true
  return answer?.path === path ? answer.ok : null
}
