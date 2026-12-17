import { useEffect, useRef, useSyncExternalStore } from 'react'
import { api, type Compare, type GitInfo } from './api'
import {
  defaultSelection, resolveSelection, type Mode, type RefSel, type Selection,
} from './compare'
import { touchesGitDirOf } from './gitPaths'
import { singleFlight } from './singleFlight'
import { getApp, select, touchesRepo, useApp } from './store'

export type ViewMode = 'file' | 'diff'

export interface GitState {
  info: GitInfo | null
  /** The repository `info` and `changes` were read for. */
  loadedRepo: string | null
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
const PERSISTED = ['selections', 'reviewed', 'autoSync', 'syncMinutes', 'sideBySide'] as const
const STALE_MS = 60_000

function load(): Partial<GitState> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}

let state: GitState = {
  info: null,
  loadedRepo: null,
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
  autoSync: true,
  syncMinutes: 5,
  sideBySide: false,
  ...load(),
}

const listeners = new Set<() => void>()

function set(patch: Partial<GitState>) {
  state = { ...state, ...patch }
  const persisted = Object.fromEntries(PERSISTED.map((k) => [k, state[k]]))
  localStorage.setItem(KEY, JSON.stringify(persisted))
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

export const getGit = () => state

const repoNow = () => getApp().repo

/** The saved selection for a repository, else the default for what it looks like. */
export function selectionFor(s: GitState, repo: string | null): Selection | null {
  if (!repo) return null
  const saved = s.selections[repo]
  if (saved) return saved
  return s.info && s.loadedRepo === repo && s.info.is_repo ? defaultSelection(s.info) : null
}

export const reviewedFor = (s: GitState, repo: string | null) => (repo ? (s.reviewed[repo] ?? null) : null)

export function canSwap(sel: Selection): boolean {
  return sel.compare.kind === 'rev' && sel.base.kind === 'rev'
}

/** Epoch ms of the most recent fetch, from this app or from anything else that ran one. */
export function lastSyncMs(s: GitState): number {
  return Math.max(s.lastSync, (s.info?.last_fetch ?? 0) * 1000)
}

export async function refreshInfo() {
  const repo = repoNow()
  if (!repo) return set({ info: null, loadedRepo: null, changes: null, changesError: null })
  try {
    const info = await api.gitInfo(repo)
    if (repoNow() !== repo) return
    set({ info, loadedRepo: repo })
  } catch (e) {
    if (repoNow() !== repo) return
    set({ info: null, loadedRepo: repo, changes: null, changesError: String(e) })
  }
}

let changesSeq = 0

export async function refreshChanges() {
  const repo = repoNow()
  const seq = ++changesSeq
  const sel = selectionFor(state, repo)
  if (!repo || !sel || !state.info?.is_repo) return set({ changes: null, changesError: null, loadingChanges: false })
  const r = resolveSelection(sel, reviewedFor(state, repo))
  if ('error' in r) return set({ changes: null, changesError: r.error, loadingChanges: false })
  set({ loadingChanges: true })
  try {
    const changes = await api.gitCompare(repo, r.base, r.compare, r.sinceFork)
    if (seq === changesSeq) set({ changes, changesError: null, loadingChanges: false })
  } catch (e) {
    if (seq === changesSeq) set({ changes: null, changesError: String(e), loadingChanges: false })
  }
}

function updateSelection(f: (s: Selection) => Selection) {
  const repo = repoNow()
  const cur = selectionFor(state, repo)
  if (!repo || !cur) return
  set({ selections: { ...state.selections, [repo]: f(cur) } })
  void refreshChanges()
}

export const setBase = (base: RefSel) => updateSelection((s) => ({ ...s, base }))
export const setCompare = (compare: RefSel) => updateSelection((s) => ({ ...s, compare }))
export const setMode = (mode: Mode) => updateSelection((s) => ({ ...s, mode }))
export const setSelection = (sel: Selection) => updateSelection(() => sel)
export const swap = () =>
  updateSelection((s) => (canSwap(s) ? { ...s, base: s.compare, compare: s.base } : s))

export function markReviewed() {
  const repo = repoNow()
  const sha = state.info?.head_sha
  if (!repo || !sha) return
  set({ reviewed: { ...state.reviewed, [repo]: sha } })
  void refreshChanges()
}

export async function syncNow() {
  const repo = repoNow()
  if (!repo || state.syncing) return
  if (!state.info?.remotes.length) return set({ syncError: 'This repository has no remotes to update from.' })
  set({ syncing: true, syncError: null })
  try {
    await api.gitFetch(repo)
    if (repoNow() !== repo) return set({ syncing: false })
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
  const repo = repoNow()
  if (!repo) return
  if (infoStale || state.info === null || state.loadedRepo !== repo) {
    infoStale = false
    await refreshInfo()
  }
  await refreshChanges()
})

/** Refreshes git info and the change list, debounced, whenever the repository or a change inside it moves. */
export function useGitRefresh(repo: string | null, tick: number) {
  const shown = useRef<string | null>(null)
  useEffect(() => {
    set({ syncError: null, info: null, loadedRepo: null, changes: null, changesError: null })
  }, [repo])

  useEffect(() => {
    const switched = shown.current !== repo
    shown.current = repo
    const changed = getApp().changed
    if (!switched && !touchesRepo(repo, changed)) return
    if (repo && touchesGitDirOf(repo, changed)) infoStale = true
    const id = setTimeout(() => void refreshAll(), switched ? 0 : 300)
    return () => clearTimeout(id)
  }, [repo, tick])
}

/** Fetches on an interval and on window focus, and once at launch or when auto-sync is switched on. Never on a selection change. Fetch errors land in `syncError`. */
export function useGitAutoSync() {
  const repo = useApp().repo
  const g = useGit()
  const hasRemotes = !!g.info?.remotes.length && g.loadedRepo === repo
  const { autoSync, syncMinutes } = g
  const armed = useRef(true)

  useEffect(() => {
    armed.current = true
  }, [autoSync])

  useEffect(() => {
    if (!repo || !autoSync || !hasRemotes) return
    const stale = () => Date.now() - lastSyncMs(state) > STALE_MS
    if (armed.current) {
      armed.current = false
      if (stale()) void syncNow()
    }
    const id = setInterval(() => void syncNow(), syncMinutes * 60_000)
    const onFocus = () => stale() && void syncNow()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', onFocus)
    }
  }, [repo, autoSync, hasRemotes, syncMinutes])
}
