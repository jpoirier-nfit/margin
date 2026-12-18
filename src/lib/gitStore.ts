import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { api, type ChangedFile, type Compare, type GitInfo } from './api'
import { hasNoTextDiff } from './fileKind'
import {
  defaultSelection, resolveSelection, type Mode, type RefSel, type Selection,
} from './compare'
import { repoCache } from './gitCache'
import { touchesGitDirOf } from './gitPaths'
import { getGitAuth } from './gitAuth'
import { toWire } from './gitAuthModel'
import { loadGit, readJson, saveGit } from './persisted'
import { isWatched } from './repoSelect'
import { singleFlight } from './singleFlight'
import { backoffMs, remotesKey as keyOf, toSyncFailure, type SyncFailure } from './syncFailure'
import { getApp, openFile, refreshGit, touchesRepo, useApp } from './store'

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
  /** The last fetch's failure, explained. Cleared by the next attempt. */
  syncFailure: SyncFailure | null
  /** Epoch ms of the last fetch this app ran. */
  lastSync: number
  /** The preview shows the diff tab only for `viewPath`. */
  viewMode: ViewMode
  viewPath: string | null
  /** A diff the AI asked for with its own base: that file's Diff tab compares `base` with the working tree of
   *  `repo`, whatever the Changes pane compares. In memory only; the owner's selections never change for it. */
  aiDiff: AiDiff | null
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
  loadedRepo: null,
  changes: null,
  changesError: null,
  loadingChanges: false,
  syncing: false,
  syncError: null,
  syncFailure: null,
  lastSync: 0,
  viewMode: 'file',
  viewPath: null,
  aiDiff: null,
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
  try {
    localStorage.setItem(KEY, JSON.stringify(saveGit(state)))
  } catch {
    // Storage full or unavailable: the panes keep working on the state in memory.
  }
  listeners.forEach((l) => l())
}

export function useGit(): GitState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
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
    // The fingerprint is read first: a change during the read leaves a stale one, so the next check re-reads.
    const fp = await api.gitFingerprint(repo).catch(() => null)
    const info = await api.gitInfo(repo)
    repoCache.putInfo(repo, info, fp)
    if (repoNow() !== repo) return
    set({ info, loadedRepo: repo })
  } catch (e) {
    if (repoNow() !== repo) return
    set({ info: null, loadedRepo: repo, changes: null, changesError: String(e) })
  }
}

let changesSeq = 0

/** What a resolved selection compares, as a string: the cached change list is only valid for the same one. */
function compareKey(s: GitState, repo: string): string | null {
  const sel = selectionFor(s, repo)
  if (!sel) return null
  const r = resolveSelection(sel, reviewedFor(s, repo))
  return 'error' in r ? null : `${r.base}|${r.compare ?? ''}|${r.sinceFork}`
}

export async function refreshChanges() {
  const repo = repoNow()
  const seq = ++changesSeq
  const sel = selectionFor(state, repo)
  if (!repo || !sel || !state.info?.is_repo) return set({ changes: null, changesError: null, loadingChanges: false })
  const r = resolveSelection(sel, reviewedFor(state, repo))
  if ('error' in r) return set({ changes: null, changesError: r.error, loadingChanges: false })
  set({ loadingChanges: true })
  repoCache.beginChanges(repo)
  try {
    const changes = await api.gitCompare(repo, r.base, r.compare, r.sinceFork)
    // Only the newest read counts: an older one landing late must not overwrite the cache or the pane,
    // and a list read for one repository must not show once the selection has moved to another.
    if (seq !== changesSeq) return
    repoCache.putChanges(repo, `${r.base}|${r.compare ?? ''}|${r.sinceFork}`, changes)
    if (repoNow() === repo) set({ changes, changesError: null, loadingChanges: false })
  } catch (e) {
    if (seq === changesSeq && repoNow() === repo) set({ changes: null, changesError: String(e), loadingChanges: false })
  }
}

/** The hide filter changed: every cached list is out of date, and the shown status and changes are read again. */
export function reloadForHiddenChange() {
  for (const repo of repoCache.repos()) repoCache.markStale(repo)
  void refreshGit()
  void refreshChanges()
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
export const swap = () =>
  updateSelection((s) => (canSwap(s) ? { ...s, base: s.compare, compare: s.base } : s))

export function markReviewed() {
  const repo = repoNow()
  const sha = state.info?.head_sha
  if (!repo || !sha) return
  set({ reviewed: { ...state.reviewed, [repo]: sha } })
  void refreshChanges()
}

/** Epoch ms of the last fetch attempt, failed or not, so a failing remote is not retried on every focus. */
let lastAttempt = 0

/** After a failure, automatic syncs for the same repository and remotes stay quiet until `until`. */
let backoff: { repo: string; remotes: string; until: number } | null = null

const remotesKey = () => keyOf(state.info?.remote_urls ?? [])

function inBackoff(): boolean {
  const repo = repoNow()
  if (!backoff || backoff.repo !== repo || backoff.remotes !== remotesKey()) return false
  return Date.now() < backoff.until
}

/** The timer and focus entry point: skipped while a failed remote is being left alone. */
function syncAutomatically() {
  if (!inBackoff()) void syncNow({ background: true })
}

/** Repositories where the automatic sign-in try has already run this session. */
const signInTried = new Set<string>()

/**
 * `background` is a timer, focus or launch sync: it never signs in. A manual update signs in once per
 * repository per session (first failed login) when the owner turned that on; `signIn` is the Sign in button.
 */
export async function syncNow(opts: { background?: boolean; signIn?: boolean } = {}) {
  const repo = repoNow()
  if (!repo || state.syncing) return
  if (!state.info?.remotes.length) return set({ syncError: 'This repository has no remotes to update from.' })
  lastAttempt = Date.now()
  backoff = null
  const auth = getGitAuth()
  const signIn = !!opts.signIn || (!opts.background && auth.enabled && !signInTried.has(repo))
  set({ syncing: true, syncError: null, syncFailure: null })
  try {
    await api.gitFetch(repo, signIn ? toWire(auth) : null)
    if (repoNow() !== repo) return set({ syncing: false })
    set({ syncing: false, lastSync: Date.now() })
    await refreshInfo()
    await refreshChanges()
  } catch (e) {
    if (repoNow() !== repo) return set({ syncing: false })
    const failure = toSyncFailure(e)
    if (signIn && failure.kind === 'auth_required') signInTried.add(repo)
    backoff = { repo, remotes: remotesKey(), until: Date.now() + backoffMs(failure.kind) }
    set({ syncing: false, syncFailure: failure })
  }
}

export const setAutoSync = (autoSync: boolean) => set({ autoSync })
export const setSyncMinutes = (syncMinutes: number) => set({ syncMinutes })
export const setSideBySide = (sideBySide: boolean) => set({ sideBySide })

/** The owner picks File or Diff; the AI's base gives way to the Changes pane's comparison. */
export function setViewMode(viewMode: ViewMode) {
  set({ viewMode, viewPath: getApp().selected, aiDiff: null })
}

/** Puts `absPath` on its diff tab, shown whenever its tab is in front, with the Changes pane's comparison. */
export const showDiff = (absPath: string) => set({ viewMode: 'diff', viewPath: absPath, aiDiff: null })

export interface AiDiff {
  path: string
  repo: string
  base: string
}

/** Puts `absPath` on its diff tab for the AI. With `base`, the tab compares that base with `repo`'s working tree;
 *  without, it shows the Changes pane's comparison. One AI base at a time. */
export const showAiDiff = (absPath: string, repo: string, base: string | null) =>
  set({ viewMode: 'diff', viewPath: absPath, aiDiff: base ? { path: absPath, repo, base } : null })

/** Drops the AI's base once no open tab shows its file. */
export function dropAiDiffUnlessOpen(open: (path: string) => boolean) {
  if (state.aiDiff && !open(state.aiDiff.path)) set({ aiDiff: null })
}

/** The changed-file entry the diff tab of an AI base shows: `path` relative to the repository, binary for media. */
export const aiDiffFile = (ai: AiDiff): ChangedFile => ({
  path: ai.path.slice(ai.repo.length + 1),
  old_path: null,
  status: 'modified',
  added: null,
  deleted: null,
  binary: hasNoTextDiff(ai.path),
})

/** Selects a file and opens it on its diff tab with the Changes pane's comparison. */
export function openDiff(absPath: string, permanent = false) {
  openFile(absPath, permanent)
  set({ viewMode: 'diff', viewPath: absPath, aiDiff: null })
}

let infoStale = false
let verifyFingerprint = false

/** Shows what is cached for `repo` at once, or clears the panes when nothing is. The re-read follows. */
function activate(repo: string | null) {
  const e = repo ? repoCache.get(repo) : undefined
  const reset = { syncError: null, syncFailure: null, changesError: null }
  if (!repo || !e?.info) return set({ ...reset, info: null, loadedRepo: null, changes: null })
  const key = compareKey({ ...state, info: e.info, loadedRepo: repo }, repo)
  set({ ...reset, info: e.info, loadedRepo: repo, changes: key !== null && key === e.changesKey ? e.changes : null })
  verifyFingerprint = true
}

/**
 * Branch info only changes when something under `.git` does; the change list changes with every edit.
 * A repository shown from the cache is checked against its fingerprint and re-read only when it moved
 * or a change landed in it since it was cached.
 */
const refreshAll = singleFlight(async () => {
  const repo = repoNow()
  if (!repo) return
  const shown = state.info !== null && state.loadedRepo === repo
  if (infoStale || !shown) {
    infoStale = false
    verifyFingerprint = false
    await refreshInfo()
  } else if (verifyFingerprint) {
    verifyFingerprint = false
    const fp = await api.gitFingerprint(repo).catch(() => null)
    if (repoNow() !== repo) return
    if (fp === null || fp !== repoCache.peek(repo)?.fp) {
      repoCache.markStale(repo)
      await refreshInfo()
      void refreshGit()
    }
  }
  const e = repoCache.peek(repo)
  const current = shown && !!e && !e.changesDirty && state.changes !== null && state.changes === e.changes
  if (!current || !isWatched(repo, getApp().root)) await refreshChanges()
})

/** Refreshes git info and the change list, debounced, whenever the repository or a change inside it moves. */
export function useGitRefresh(repo: string | null, tick: number) {
  const shown = useRef<string | null>(null)
  useLayoutEffect(() => activate(repo), [repo])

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

/**
 * When the user has turned auto-sync on: fetches on an interval and on window focus, and once at
 * launch or when auto-sync is switched on. Never on a selection change. Fetch errors land in `syncError`.
 */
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
    const stale = () => Date.now() - Math.max(lastSyncMs(state), lastAttempt) > STALE_MS && !inBackoff()
    if (armed.current) {
      armed.current = false
      if (stale()) void syncNow({ background: true })
    }
    const id = setInterval(syncAutomatically, syncMinutes * 60_000)
    const onFocus = () => stale() && void syncNow({ background: true })
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', onFocus)
    }
  }, [repo, autoSync, hasRemotes, syncMinutes])
}
