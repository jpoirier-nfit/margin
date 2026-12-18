import { useEffect, useState } from 'react'
import { api } from './api'

let asked: Promise<string> | null = null

/** The home folder, asked of the backend once per session; '' when it is unknown. */
export const homeDir = (): Promise<string> => (asked ??= api.homeDir().catch(() => ''))

/** The home folder for display, null until it is known or when there is none. */
export function useHomeDir(): string | null {
  const [home, setHome] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void homeDir().then((h) => live && setHome(h || null))
    return () => {
      live = false
    }
  }, [])
  return home
}
