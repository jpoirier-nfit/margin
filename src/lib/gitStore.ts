import { useEffect, useSyncExternalStore } from 'react'
import { api, type Compare, type GitInfo } from './api'
import {
  defaultSelection, resolveSelection, type Mode, type RefSel, type Selection,
} from './compare'
import { touchesGitDir } from './gitPaths'
import { loadGit, readJson, saveGit } from './persisted'
import { singleFlight } from './singleFlight'
import { getApp, select, useApp } from './store'

export type ViewMode = 'file' | 'diff'

export interface GitState {
  info: GitInfo | null
  /** The root `info` and `changes` were read for. */
  loadedRoot: string | null
  changes: Compare | null
  changesError: string | null
  loadingChanges: boolean
  syncing: boolean
  syncError: string | null
  /** Epoch ms of the last fetch this app ran. */
  lastSync: number
  /** The preview shows the diff tab only for `viewPath`. */
  viewMode: ViewMode
  viewPath: string | null
  // persisted
  selections: Record<string, Selection>
  reviewed: Record<string, string>
  autoSync: boolean
  syncMinutes: number
  sideBySide: boolean
}

const KEY = 'margin.git.v1'
const STALE_MS = 60_000

function load(): Partial<GitState> {
  try {
    return loadGit(readJson(localStorage.getItem(KEY)))
  } catch {
    return {}
  }
}

let state: GitState = {
  info: null,
  loadedRoot: null,
  changes: null,
  changesError: null,
  loadingChanges: false,
  syncing: false,
  syncError: null,
  lastSync: 0,
  viewMode: 'file',
  viewPath: null,
  selections: {},
  reviewed: {},
  autoSync: false,
  syncMinutes: 5,
  sideBySide: false,
  ...load(),
}

const listeners = new Set<() => void>()

function set(patch: Partial<GitState>) {
  state = { ...state, ...patch }
  localStorage.setItem(KEY, JSON.stringify(saveGit(state)))
  listeners.forEach((l) => l())
}

export function useGit(): GitState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

const rootNow = () => getApp().root

/** The saved selection for a root, else the default for what its repo looks like. */
export function selectionFor(s: GitState, root: string | null): Selection | null {
  if (!root) return null
  const saved = s.selections[root]
  if (saved) return saved
  return s.info && s.loadedRoot === root && s.info.is_repo ? defaultSelection(s.info) : null
}

export const reviewedFor = (s: GitState, root: string | null) => (root ? (s.reviewed[root] ?? null) : null)

export function canSwap(sel: Selection): boolean {
  return sel.compare.kind === 'rev' && sel.base.kind === 'rev'
}

/** Epoch ms of the most recent fetch, from this app or from anything else that ran one. */
export function lastSyncMs(s: GitState): number {
  return Math.max(s.lastSync, (s.info?.last_fetch ?? 0) * 1000)
}

export async function refreshInfo() {
  const root = rootNow()
  if (!root) return set({ info: null, loadedRoot: null, changes: null, changesError: null })
  try {
    const info = await api.gitInfo(root)
    if (rootNow() !== root) return
    set({ info, loadedRoot: root })
  } catch (e) {
    if (rootNow() !== root) return
    set({ info: null, loadedRoot: root, changes: null, changesError: String(e) })
  }
}

let changesSeq = 0

export async function refreshChanges() {
  const root = rootNow()
  const seq = ++changesSeq
  const sel = selectionFor(state, root)
  if (!root || !sel || !state.info?.is_repo) return set({ changes: null, changesError: null, loadingChanges: false })
  const r = resolveSelection(sel, reviewedFor(state, root))
  if ('error' in r) return set({ changes: null, changesError: r.error, loadingChanges: false })
  set({ loadingChanges: true })
  try {
    const changes = await api.gitCompare(root, r.base, r.compare, r.sinceFork)
    if (seq === changesSeq) set({ changes, changesError: null, loadingChanges: false })
  } catch (e) {
    if (seq === changesSeq) set({ changes: null, changesError: String(e), loadingChanges: false })
  }
}

function updateSelection(f: (s: Selection) => Selection) {
  const root = rootNow()
  const cur = selectionFor(state, root)
  if (!root || !cur) return
  set({ selections: { ...state.selections, [root]: f(cur) } })
  void refreshChanges()
}

export const setBase = (base: RefSel) => updateSelection((s) => ({ ...s, base }))
export const setCompare = (compare: RefSel) => updateSelection((s) => ({ ...s, compare }))
export const setMode = (mode: Mode) => updateSelection((s) => ({ ...s, mode }))
export const swap = () =>
  updateSelection((s) => (canSwap(s) ? { ...s, base: s.compare, compare: s.base } : s))

export function markReviewed() {
  const root = rootNow()
  const sha = state.info?.head_sha
  if (!root || !sha) return
  set({ reviewed: { ...state.reviewed, [root]: sha } })
  void refreshChanges()
}

/** Epoch ms of the last fetch attempt, failed or not, so a failing remote is not retried on every focus. */
let lastAttempt = 0

export async function syncNow() {
  const root = rootNow()
  if (!root || state.syncing) return
  if (!state.info?.remotes.length) return set({ syncError: 'This repository has no remotes to update from.' })
  lastAttempt = Date.now()
  set({ syncing: true, syncError: null })
  try {
    await api.gitFetch(root)
    if (rootNow() !== root) return set({ syncing: false })
    set({ syncing: false, lastSync: Date.now() })
    await refreshInfo()
    await refreshChanges()
  } catch (e) {
    set({ syncing: false, syncError: String(e) })
  }
}

export const setAutoSync = (autoSync: boolean) => set({ autoSync })
export const setSyncMinutes = (syncMinutes: number) => set({ syncMinutes })
export const setSideBySide = (sideBySide: boolean) => set({ sideBySide })

export function setViewMode(viewMode: ViewMode) {
  set({ viewMode, viewPath: getApp().selected })
}

/** Selects a file and opens it on its diff tab. */
export function openDiff(absPath: string) {
  select(absPath)
  set({ viewMode: 'diff', viewPath: absPath })
}

let infoStale = false

/** Branch info only changes when something under `.git` does; the change list changes with every edit. */
const refreshAll = singleFlight(async () => {
  if (infoStale || state.info === null || state.loadedRoot !== rootNow()) {
    infoStale = false
    await refreshInfo()
  }
  await refreshChanges()
})

/** Refreshes git info and the change list, debounced, whenever the root or the fs tick moves. */
export function useGitRefresh(root: string | null, tick: number) {
  useEffect(() => {
    set({ syncError: null, info: null, changes: null, changesError: null })
  }, [root])

  useEffect(() => {
    if (touchesGitDir(getApp().changed)) infoStale = true
    const id = setTimeout(() => void refreshAll(), 300)
    return () => clearTimeout(id)
  }, [root, tick])
}

/**
 * When the user has turned auto-sync on: fetches on root change, on an interval and on window
 * focus. Fetch errors land in `syncError`.
 */
export function useGitAutoSync() {
  const root = useApp().root
  const g = useGit()
  const hasRemotes = !!g.info?.remotes.length && g.loadedRoot === root
  const { autoSync, syncMinutes } = g

  useEffect(() => {
    if (!root || !autoSync || !hasRemotes) return
    const stale = () => Date.now() - Math.max(lastSyncMs(state), lastAttempt) > STALE_MS
    if (stale()) void syncNow()
    const id = setInterval(() => void syncNow(), syncMinutes * 60_000)
    const onFocus = () => stale() && void syncNow()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', onFocus)
    }
  }, [root, autoSync, hasRemotes, syncMinutes])
}
