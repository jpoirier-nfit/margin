import { api } from './api'
import { resolveLink } from './mdLinks'
import { isUnder } from './tabs'

const inside = (root: string, path: string) => path === root || isUnder(root, path)

/**
 * The asset URL for a Markdown image on disk, or null when it may not load. `src` resolves against the folder of
 * `from` (the viewed file) like a link (`resolveLink`). The file must be inside `root` as written, once symlinks are
 * resolved (`canonicalize`), and as the canonical path `allowMedia` returns; only then is it added to the asset scope
 * and named by that path. Anything else (no root, no file location, outside the folder, missing, not media) is null.
 */
export async function localImageUrl(src: string | undefined, from: string | null, root: string | null): Promise<string | null> {
  if (!root) return null
  const target = resolveLink(src, from)
  if (target.kind !== 'file' || !inside(root, target.path)) return null
  try {
    const real = await api.canonicalize(target.path)
    if (!inside(root, real)) return null
    const named = await api.allowMedia(real)
    return inside(root, named) ? api.assetUrl(named) : null
  } catch {
    return null
  }
}
