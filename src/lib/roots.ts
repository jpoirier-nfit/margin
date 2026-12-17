export const MAX_RECENT_ROOTS = 8

/** What a root remembers about the tree view, restored when it becomes the root again. */
export interface RootView {
  selected: string | null
  expanded: string[]
}
export type ViewsByRoot = Record<string, RootView>

/** Puts a root first, drops its earlier entry and keeps the newest MAX_RECENT_ROOTS. */
export const withRecentRoot = (recents: string[], root: string): string[] =>
  [root, ...recents.filter((r) => r !== root)].slice(0, MAX_RECENT_ROOTS)

export const withoutRecentRoot = (recents: string[], root: string): string[] =>
  recents.filter((r) => r !== root)

export const viewFor = (all: ViewsByRoot, root: string): RootView =>
  all[root] ?? { selected: null, expanded: [] }
