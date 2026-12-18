import { canClimbTo, goUpOnKey, upTarget } from './crumbs'
import { getFileOps, setSelection, stopRename } from './fileOpsStore'
import { homeDir } from './home'
import { activatePane, getApp, paneView, setRoot } from './store'
import { emptySelection } from './treeSelection'

/** Where each pane is going while its root change is in flight, so a second Cmd-Up climbs from there. */
const pending = new Map<string, string>()

/**
 * Roots files pane `id` at `path` (a breadcrumb folder or the folder above): makes the pane active, drops its
 * selection and any rename, then sets the root as Set as root does. Refuses a folder `canClimbTo` does not allow.
 * Everything before `setRoot` runs at once, so a second call already sees `pending`.
 */
async function rootPane(id: string, path: string, home: string) {
  if (!canClimbTo(path, home)) return
  activatePane(id)
  setSelection(id, emptySelection)
  if (getFileOps().renaming?.pane === id) stopRename()
  pending.set(id, path)
  try {
    await setRoot(path)
  } finally {
    if (pending.get(id) === path) pending.delete(id)
  }
}

/** Roots files pane `id` at a breadcrumb folder. */
export async function setPaneRoot(id: string, path: string) {
  await rootPane(id, path, await homeDir())
}

/** Roots files pane `id` at the folder above its root, or above the root it is already going to; stops below home. */
export async function goUp(id: string) {
  const home = await homeDir()
  const from = pending.get(id) ?? paneView(getApp(), id).root
  const up = from ? upTarget(from, home) : null
  if (up) await rootPane(id, up, home)
}

/** What a files pane's breadcrumb, ".." row and keys call. Each moves focus to the pane's tree, then navigates. */
export function paneNav(id: string, focusTree: () => void) {
  const goTo = (path: string) => {
    focusTree()
    void setPaneRoot(id, path)
  }
  const up = () => {
    focusTree()
    void goUp(id)
  }
  return { goTo, up, onKeyDown: (e: Parameters<typeof goUpOnKey>[0]) => goUpOnKey(e, up) }
}
