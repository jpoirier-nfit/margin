/** What a swipe (`swipe.ts`) does in each pane that shows a file. */
import { closeShownTab } from './closeTab'
import { flushNotes, unsavedNotes } from './noteSaver'
import { closeSplitByOwner } from './reopenTab'
import { fileTowards, getApp, setTabNotice } from './store'
import type { SwipePane } from './swipe'

/** Saves the shown file's edits before a swipe leaves it. False when they cannot be saved (it then stays, with a notice)
 *  or when another file is shown by the time they are. */
async function savedShown(): Promise<boolean> {
  const path = getApp().selected
  if (path && unsavedNotes().includes(path) && (await flushNotes([path])).length) {
    setTabNotice(`"${path.slice(path.lastIndexOf('/') + 1)}" could not be saved, so the swipe left it open.`)
    return false
  }
  return getApp().selected === path
}

/** The Preview pane: its list is the one the top bar's arrows go through. */
export const viewerSwipes: SwipePane = {
  file: () => getApp().selected,
  async find(dir) {
    const to = await fileTowards(dir)
    return to && { path: to.path, go: async () => void ((await savedShown()) && (await to.go())) }
  },
  closes: () => getApp().tabs.active !== null,
  close: closeShownTab,
}

/** A split pane: it shows one file for as long as it is open, so its own list has nothing before or after it. */
export const splitSwipes = (params: Record<string, unknown> & { path: string }, close: () => void): SwipePane => ({
  file: () => params.path,
  find: async () => null,
  closes: () => true,
  close: () => closeSplitByOwner(params, close),
})
