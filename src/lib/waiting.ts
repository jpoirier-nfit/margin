import { useSyncExternalStore } from 'react'
import { isHiddenTab, type Tabs } from './tabs'

/** A file the AI opened in the background that the owner has not looked at yet. */
export interface Waiting {
  root: string
  path: string
  /** When it was opened, in ms since the epoch. */
  at: number
}

/** Newest first. In memory only: nothing here is saved, and a restart starts empty. */
let waiting: readonly Waiting[] = []
const listeners = new Set<() => void>()

function update(next: readonly Waiting[]) {
  if (next.length === waiting.length && next.every((w, i) => w === waiting[i])) return
  waiting = next
  listeners.forEach((l) => l())
}

export const getWaiting = () => waiting

/** Puts `path` at the top; a file already waiting stays one entry, with the later time. */
export const addWaiting = (root: string, path: string) =>
  update([{ root, path, at: Date.now() }, ...waiting.filter((w) => w.root !== root || w.path !== path)])

/** Takes a file off the list: it is on screen now. */
export const dropWaiting = (path: string) => update(waiting.filter((w) => w.path !== path))

/** Takes off the files of `root` that are shown, closed or hidden. Another root's files wait until it is back. */
export const settleWaiting = (root: string | null, tabs: Tabs) =>
  update(waiting.filter((w) => w.root !== root || (w.path !== tabs.active && tabs.tabs.some((t) => t.path === w.path && !isHiddenTab(t)))))

/** Points the entries at where a move or rename put their files. */
export function remapWaiting(at: (path: string) => string) {
  const moved = waiting.map((w) => (at(w.path) === w.path ? w : { ...w, path: at(w.path) }))
  update(moved.filter((w, i) => moved.findIndex((x) => x.root === w.root && x.path === w.path) === i))
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** The files of `root` that wait, newest first. */
export const useWaiting = (root: string | null) => useSyncExternalStore(subscribe, getWaiting, getWaiting).filter((w) => w.root === root)
