import type { RepoScan } from './api'
import { Lru } from './lru'

const LOOKUP_CAP = 500
const SCAN_CAP = 8

/** Where git reads from: the selection when it is inside the root, else the root. */
export function anchorFor(root: string | null, selected: string | null): string | null {
  if (!root) return null
  return selected && isWithin(root, selected) ? selected : root
}

export function isWithin(dir: string, path: string): boolean {
  return path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`)
}

export const repoName = (path: string) => path.split('/').filter(Boolean).pop() ?? path

/** Whether a batch of changed paths created or removed a `.git`, which changes what is a repository. */
export function movesRepoBoundary(paths: string[]): boolean {
  return paths.some((p) => p.endsWith('/.git'))
}

/** Whether the file watcher on `root` sees every change inside `repo`. */
export function isWatched(repo: string, root: string | null): boolean {
  return !!root && isWithin(root, repo)
}

/** Memory of which repository holds a path; `null` records that none does. */
export const repoLookups = new Lru<string | null>(LOOKUP_CAP)

export type RepoScanResult = RepoScan & { root: string }

/** Repositories found below a root. */
export const repoScans = new Lru<RepoScanResult>(SCAN_CAP)

export function forgetRepoBoundaries() {
  repoLookups.clear()
  repoScans.clear()
}

/** The repository holding `anchor`, from memory when known. `find` asks the backend. */
export async function lookupRepo(
  anchor: string,
  find: (path: string) => Promise<string | null>,
  cache: Lru<string | null> = repoLookups,
): Promise<string | null> {
  const known = cache.get(anchor)
  if (known !== undefined) return known
  const repo = await find(anchor).catch(() => null)
  cache.set(anchor, repo)
  return repo
}
