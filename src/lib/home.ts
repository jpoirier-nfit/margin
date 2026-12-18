import { useEffect, useState } from 'react'
import { api } from './api'

let asked: Promise<string> | null = null
let known: string | null = null

/** The home folder, asked of the backend once per session; '' when it is unknown or the call fails. */
export const homeDir = (): Promise<string> =>
  (asked ??= api.homeDir().catch(() => null).then((h) => {
    known = h || null
    return h ?? ''
  }))

/** The home folder for display, null until it is known or when there is none. */
export function useHomeDir(): string | null {
  const [home, setHome] = useState<string | null>(known)
  useEffect(() => {
    let live = true
    void homeDir().then((h) => live && setHome(h || null))
    return () => {
      live = false
    }
  }, [])
  return home
}
