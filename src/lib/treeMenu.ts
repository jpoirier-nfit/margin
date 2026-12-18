/** The files tree's context menu and keyboard routing, as data: which items show, which are disabled and
 *  why, and which key does what. Pure; `TreePane` renders and runs them. */

import type { Clipboard } from './fileOps'
import type { FileOpsSettings } from './settings'
import { dropTarget, parentOf, pasteTarget } from './treeSelection'

export type MenuId =
  | 'undo' | 'redo' | 'newNote' | 'newFile' | 'newFolder' | 'rename' | 'duplicate' | 'cut' | 'copy' | 'paste'
  | 'trash' | 'reveal' | 'copyPath' | 'setRoot' | 'newPane'

export interface MenuItem {
  id: MenuId
  label: string
  /** Why the item cannot run now; null when it can. */
  disabled: string | null
}

export type MenuEntry = MenuItem | 'sep'

export interface MenuTarget {
  path: string
  isDir: boolean
}

export interface MenuContext {
  flags: FileOpsSettings
  root: string
  /** The rows the menu acts on; empty for the pane background, which stands for the root. */
  targets: MenuTarget[]
  clipboard: Clipboard | null
  /** Descriptions of what Undo and Redo would do, null when there is nothing. */
  undo: string | null
  redo: string | null
}

const off = (on: boolean, what: string) => (on ? null : `${what} is off in Settings.`)
const item = (id: MenuId, label: string, disabled: string | null = null): MenuItem => ({ id, label, disabled })

/** Why pasting into `dir` cannot happen, or null. */
export function pasteBlocked(clip: Clipboard | null, dir: string, root: string, flags: FileOpsSettings): string | null {
  if (!clip || clip.paths.length === 0) return 'Cut or copy something first.'
  const reason = clip.mode === 'cut' ? off(flags.move, 'Moving') : off(flags.copy, 'Copying')
  if (reason) return reason
  const drop = dropTarget(clip.paths, { path: dir, isDir: true }, root, clip.mode === 'copy')
  return drop.ok ? null : drop.reason
}

/** The menu for `ctx`. With the master switch off it is the read-only menu: notes, reveal, copy path, panes. */
export function menuItems(ctx: MenuContext): MenuEntry[] {
  const { flags, root, targets } = ctx
  const ops = flags.master
  const single = targets.length === 1 ? targets[0] : null
  const folder = targets.length === 0 ? { path: root, isDir: true } : single?.isDir ? single : null
  const out: MenuEntry[] = []

  if (targets.length === 0 && ops) {
    out.push(
      item('undo', ctx.undo ? `Undo ${ctx.undo}` : 'Undo', ctx.undo ? null : 'Nothing to undo.'),
      item('redo', ctx.redo ? `Redo ${ctx.redo}` : 'Redo', ctx.redo ? null : 'Nothing to redo.'),
      'sep',
    )
  }
  if (folder) {
    out.push(item('newNote', 'New note here'))
    if (ops && flags.newFileAnyType) out.push(item('newFile', 'New file here...'))
    out.push(item('newFolder', 'New folder here', ops ? off(flags.newFolder, 'New folder') : null))
  }
  if (ops) {
    if (targets.length) {
      const parents = new Set(targets.map((t) => parentOf(t.path)))
      if (out.length) out.push('sep')
      out.push(
        item('rename', 'Rename', off(flags.rename, 'Renaming') ?? (single ? null : 'Select one item to rename.')),
        item('duplicate', 'Duplicate', off(flags.copy, 'Copying') ?? (parents.size === 1 ? null : 'Select items in one folder to duplicate.')),
        item('cut', 'Cut', off(flags.move, 'Moving')),
        item('copy', 'Copy', off(flags.copy, 'Copying')),
      )
    } else if (out.length) out.push('sep')
    const dest = pasteTarget(single ?? (targets.length ? null : { path: root, isDir: true }), root)
    const pasteReason = targets.length > 1 ? 'Select one folder to paste into.' : pasteBlocked(ctx.clipboard, dest, root, flags)
    out.push(item('paste', ctx.clipboard?.paths.length ? `Paste ${countLabel(ctx.clipboard.paths.length)}` : 'Paste', pasteReason))
    if (targets.length) out.push('sep', item('trash', 'Move to Trash', off(flags.trash, 'Move to Trash')))
  }
  if (out.length) out.push('sep')
  out.push(item('reveal', 'Reveal in Finder'), item('copyPath', targets.length > 1 ? 'Copy paths' : 'Copy path'))
  if (folder) {
    if (folder.path !== root) out.push(item('setRoot', 'Set as root'))
    out.push(item('newPane', 'Open in new view'))
  }
  return out
}

const countLabel = (n: number) => (n === 1 ? '1 item' : `${n} items`)

export interface Keyish {
  key: string
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
}

/** Cmd-Z and Cmd-Shift-Z anywhere outside a text field (a text field keeps its own undo). */
export function undoKey(e: Keyish, inText: boolean): 'undo' | 'redo' | null {
  if (inText || !e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'z') return null
  return e.shiftKey ? 'redo' : 'undo'
}

export type TreeKey = 'selectAll' | 'rename' | 'trash' | 'clear'

/** Keys the focused tree handles; never while typing in a field, such as the rename box. */
export function treeKey(e: Keyish, inText: boolean): TreeKey | null {
  if (inText || e.ctrlKey || e.altKey) return null
  if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'a') return 'selectAll'
  if (e.metaKey && e.key === 'Backspace') return 'trash'
  if (e.metaKey || e.shiftKey) return null
  if (e.key === 'F2' || e.key === 'Enter') return 'rename'
  if (e.key === 'Delete') return 'trash'
  if (e.key === 'Escape') return 'clear'
  return null
}

/** A cut, copy or paste event belongs to the tree only when the tree has focus and no text field does. */
export const clipboardForTree = (inText: boolean, inTree: boolean) => inTree && !inText
