import { isUnder } from './tabs'

/** One part of a path shown in the preview header. */
export interface PathPart {
  /** The part's own name. */
  name: string
  /** The absolute path up to and including this part. */
  path: string
  /** Whether a click can reveal it: it is the open folder or under it. */
  inTree: boolean
  /** Whether it is a folder: every part but the last. */
  isDir: boolean
}

/**
 * The parts of the absolute `path`, each with the path up to it, for the preview header. Parts at or under `root`
 * can be revealed in the tree; parts above it are not in the tree. `.` and `..` parts are dropped, and a path that
 * held a `..` reveals nothing, since its prefixes may not be where they look.
 */
export function pathParts(path: string, root: string | null): PathPart[] {
  const all = path.split('/')
  const names = all.filter((n) => n !== '' && n !== '.' && n !== '..')
  const revealable = root !== null && !all.includes('..')
  return names.map((name, i) => {
    const upTo = `/${names.slice(0, i + 1).join('/')}`
    return { name, path: upTo, inTree: revealable && (upTo === root || isUnder(root, upTo)), isDir: i < names.length - 1 }
  })
}
