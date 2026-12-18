import { getApp, loadHome, useApp } from './store'

/** The home folder, from the app store once the backend has answered; '' when it is unknown or the call fails. */
export async function homeDir(): Promise<string> {
  await loadHome()
  return getApp().home ?? ''
}

/** The home folder for display, null until it is known (App asks for it at start) or when there is none. */
export const useHomeDir = (): string | null => useApp().home
