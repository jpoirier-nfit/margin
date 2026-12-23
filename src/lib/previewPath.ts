import { isUnder } from './tabs'

/** One part of the path above the preview: a folder or the file, and whether a click shows it in the tree. */
export interface PathPart {
  label: string
  path: string
  dir: boolean
  /** The part is the files pane's root or inside it, so the tree can show it. */
  link: boolean
}

/** The parts of the absolute `path`, each after a `/`, so together they read as the path. Only parts at or below
 *  `root` are links. */
export function previewPathParts(path: string, root: string | null): PathPart[] {
  const names = path.split('/')
  return names.slice(1).map((label, i) => {
    const at = names.slice(0, i + 2).join('/')
    return { label, path: at, dir: i + 2 < names.length, link: root !== null && (at === root || isUnder(root, at)) }
  })
}
