import { useSyncExternalStore } from 'react'
import { DEFAULT_AUTH, loadAuth, type GitAuth } from './gitAuthModel'

const KEY = 'margin.gitauth.v1'

function read(): GitAuth {
  try {
    return loadAuth(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return DEFAULT_AUTH
  }
}

let auth = read()
let dialogOpen = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export const getGitAuth = () => auth

export function setGitAuth(patch: Partial<GitAuth>) {
  auth = loadAuth({ ...auth, ...patch })
  localStorage.setItem(KEY, JSON.stringify(auth))
  emit()
}

export function openGitAuthDialog(open = true) {
  dialogOpen = open
  emit()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const useGitAuth = () => useSyncExternalStore(subscribe, () => auth)
export const useGitAuthDialogOpen = () => useSyncExternalStore(subscribe, () => dialogOpen)
