import type { Compare, GitInfo } from './api'
import { Lru } from './lru'
import { isWithin } from './repoSelect'

/** Repositories kept in memory. Switching among more than this re-reads the least recently shown. */
const MAX_REPOS = 8
/** A change list or status map longer than this is not kept: it bounds one entry to about 1 MB. */
const MAX_ROWS = 5_000

/** The most paths the file watcher reports in one batch. */
export const BATCH_CAP = 500

export interface RepoEntry {
  info: GitInfo | null
  /** Fingerprint `info` was read at; null once something under `.git` moved. */
  fp: string | null
  changes: Compare | null
  /** Which base, compare side and mode `changes` answers. */
  changesKey: string | null
  changesDirty: boolean
  status: Record<string, string> | null
  statusDirty: boolean
}

const empty = (): RepoEntry => ({
  info: null, fp: null, changes: null, changesKey: null, changesDirty: true, status: null, statusDirty: true,
})

/**
 * What the git panes last read for each repository, so showing one again is instant and the
 * re-read happens in the background. No file contents or diffs are kept, only the lists.
 */
export class RepoCache {
  private items = new Lru<RepoEntry>(MAX_REPOS)

  /** The entry, marked as most recently shown. */
  get(repo: string): RepoEntry | undefined {
    return this.items.get(repo)
  }

  peek(repo: string): RepoEntry | undefined {
    return this.items.peek(repo)
  }

  repos(): string[] {
    return this.items.keys()
  }

  private edit(repo: string, f: (e: RepoEntry) => void) {
    const e = this.items.peek(repo) ?? empty()
    f(e)
    this.items.set(repo, e)
  }

  putInfo(repo: string, info: GitInfo, fp: string | null) {
    this.edit(repo, (e) => Object.assign(e, { info, fp }))
  }

  /** Call before reading the change list: a change that lands during the read marks it dirty again. */
  beginChanges(repo: string) {
    this.edit(repo, (e) => (e.changesDirty = false))
  }

  putChanges(repo: string, key: string, changes: Compare) {
    this.edit(repo, (e) => {
      const keep = changes.files.length <= MAX_ROWS
      e.changes = keep ? changes : null
      e.changesKey = keep ? key : null
    })
  }

  beginStatus(repo: string) {
    this.edit(repo, (e) => (e.statusDirty = false))
  }

  putStatus(repo: string, status: Record<string, string>) {
    this.edit(repo, (e) => (e.status = Object.keys(status).length <= MAX_ROWS ? status : null))
  }

  /** Marks everything read for `repo` as out of date. */
  markStale(repo: string) {
    const e = this.items.peek(repo)
    if (e) Object.assign(e, { fp: null, changesDirty: true, statusDirty: true })
  }

  /**
   * Records a batch of file changes: the repositories it touches need their lists re-read. The watcher
   * cuts a batch at `BATCH_CAP` paths, so a full batch may have hidden changes and counts for every repo.
   */
  noteChanges(paths: string[]) {
    const everywhere = paths.length >= BATCH_CAP
    for (const repo of this.items.keys()) {
      const e = this.items.peek(repo)
      if (!e || !(everywhere || paths.some((p) => isWithin(repo, p)))) continue
      e.changesDirty = true
      e.statusDirty = true
      if (everywhere || paths.some((p) => p.startsWith(`${repo}/.git/`))) e.fp = null
    }
  }

  clear() {
    this.items.clear()
  }
}

export const repoCache = new RepoCache()
