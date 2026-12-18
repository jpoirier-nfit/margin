import { openUrl } from '@tauri-apps/plugin-opener'
import { api } from './api'
import { kindOf, type FileKind } from './fileKind'
import { scrollToHeading, type HeadingContainer } from './headings'
import type { LinkTarget } from './mdLinks'
import { getApp, openFile, revealFolder, setAnchorTo, setJumpTo, setTabNotice, type AppState } from './store'
import { isUnder } from './tabs'

export const NOT_FOUND = 'File not found'
export const OUTSIDE = 'Outside the open folder'
export const NO_BASE = 'This preview has no file location, so its file links do not open'
export const NO_HEADING = 'Heading not found'

/** Kinds the viewer never shows as numbered lines, so a line request for them would wait forever. */
const NO_LINES: ReadonlySet<FileKind> = new Set(['image', 'video', 'audio', 'pdf', 'csv'])

const inside = (root: string, path: string) => path === root || isUnder(root, path)

/**
 * Opens a linked file the way a click in the tree does (`openFile`: tabs, history), kept like a search result. It
 * must be inside the open folder both as written and once symlinks are resolved (`canonicalize_path`), and exist; a
 * folder is shown in the tree instead. Anything else leaves the view alone and shows a tab notice. What opens is the
 * resolved path that passed the check, as the bridge does, so a symlink changed after the check cannot point the
 * open elsewhere. A line goes to the viewer's line jump and a heading in a Markdown file waits in `anchorTo` for its
 * preview; both are set before the open, so the tab's saved scroll position does not undo them, and cleared again
 * when the open is refused.
 */
export async function openLinkedFile(target: Extract<LinkTarget, { kind: 'file' }>): Promise<void> {
  const root = getApp().root
  if (!root || !inside(root, target.path)) return setTabNotice(OUTSIDE)
  let real: string
  let isDir: boolean
  try {
    real = await api.canonicalize(target.path)
    isDir = (await api.stat(real)).is_dir
  } catch {
    if (getApp().root === root) setTabNotice(NOT_FOUND)
    return
  }
  if (getApp().root !== root) return
  if (!inside(root, real)) return setTabNotice(OUTSIDE)
  if (isDir) return revealFolder(real)
  setJumpTo(target.line !== null && !NO_LINES.has(kindOf(real)) ? { path: real, line: target.line } : null)
  setAnchorTo(target.heading !== null && target.line === null && kindOf(real) === 'markdown'
    ? { path: real, fragment: target.heading }
    : null)
  openFile(real, true)
  if (getApp().selected !== real) dropLinkRequests(real, { line: false, heading: false })
}

/**
 * Clears a line jump or heading request for `path` that the view now showing it cannot carry out (a picture, a
 * load error, Markdown in Source mode), so it does not fire later. `keep` says which ones the view can use.
 */
export function dropLinkRequests(path: string, keep: { line: boolean; heading: boolean }): void {
  const { jumpTo, anchorTo } = getApp()
  if (!keep.line && jumpTo?.path === path) setJumpTo(null)
  if (!keep.heading && anchorTo?.path === path) setAnchorTo(null)
}

/** Acts on a clicked link. `container` is the preview the link is in, where a same-document heading is looked up. */
export function followLink(target: LinkTarget, container: HeadingContainer | null): void {
  switch (target.kind) {
    case 'web':
      void openUrl(target.url)
      return
    case 'heading':
      if (!container || !scrollToHeading(container, target.fragment)) setTabNotice(NO_HEADING)
      return
    case 'file':
      void openLinkedFile(target)
      return
    case 'no-base':
      setTabNotice(NO_BASE)
      return
    case 'none':
      return
  }
}

/** Scrolls the preview of `path` to the heading a link asked for, once, then clears the request. */
export function takePendingHeading(anchorTo: AppState['anchorTo'], path: string | null, container: HeadingContainer | null): void {
  if (!anchorTo || path === null || anchorTo.path !== path || !container) return
  if (!scrollToHeading(container, anchorTo.fragment)) setTabNotice(NO_HEADING)
  setAnchorTo(null)
}
