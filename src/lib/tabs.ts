export const MAX_TABS = 20

/** One open file. A preview tab (`permanent` false) is replaced by the next single-click open. */
export interface Tab {
  path: string
  permanent: boolean
  /** Set when Claude's bridge opened the file: the tab behaves as pinned and shows a mark. Pinning the file clears it. */
  source?: 'claude'
  /** A Claude tab the owner closed while the AI was active: kept with its state, out of the strip, shown as a chip. */
  hidden?: true
}

export const isClaudeTab = (x: Tab) => x.source === 'claude'
export const isHiddenTab = (x: Tab) => x.hidden === true
export const visibleTabs = (t: Tabs) => t.tabs.filter((x) => !isHiddenTab(x))

const shown = ({ hidden: _hidden, ...x }: Tab): Tab => x

export interface Tabs {
  tabs: Tab[]
  /** The tab whose file the viewer shows; null when none is open. */
  active: string | null
  /** Visible tabs' paths from least to most recently shown. Per session; decides which tab the cap closes and which
   *  tab takes over from a closed active one. A hidden tab is not in it. */
  recent: string[]
}

export const emptyTabs: Tabs = { tabs: [], active: null, recent: [] }

/** What is written to storage: order, the active tab, the preview flag and the Claude mark, never contents. */
export interface SavedTabs {
  tabs: Tab[]
  active: string | null
}

/** Tabs the cap must not close, and the ones close-others and close-all leave open. */
export interface Protected {
  pinned: readonly string[]
  /** Notes with unsaved edits. */
  dirty: readonly string[]
}

export interface OpenResult {
  tabs: Tabs
  /** The tab cap is reached and no tab may make room (for the owner: every tab is pinned, dirty or Claude's; for
   *  Claude: no hidden tab and none of Claude's own), so nothing was opened. */
  refused: boolean
  /** A tab Claude opened was closed to make room for another one Claude asked for. */
  closedClaudeTab?: string
  /** A hidden tab was closed to make room. */
  closedHiddenTab?: string
}

/** Whether `p` is a file under `root`; the disk root `/` holds every other absolute path. */
/** Whether showing `path` puts back its tab's saved scroll position: not when a search result or a link asked for a
 *  line or a heading in it. */
export const restoresScroll = (app: { jumpTo: { path: string } | null; anchorTo: { path: string } | null }, path: string | null) =>
  app.jumpTo?.path !== path && app.anchorTo?.path !== path

export const isUnder = (root: string, p: string) => (root === '/' ? p.startsWith('/') && p !== '/' : p.startsWith(`${root}/`))

const touch = (recent: string[], path: string) => [...recent.filter((p) => p !== path), path]

/** Opens `path`: activates its tab, promoting it when `permanent`, or adds one. A new preview replaces the old preview.
 * A tab `source` marks is only set on a new tab; opening an existing file again just activates it, and shows it when hidden.
 * The owner opening a Claude tab's file deliberately (`permanent`, no `source`) makes the tab theirs. */
export function openTab(t: Tabs, path: string, permanent: boolean, keep: Protected, source?: 'claude'): OpenResult {
  const at = t.tabs.findIndex((x) => x.path === path)
  if (at >= 0) {
    const was = t.tabs[at]
    let next = isHiddenTab(was) ? shown(was) : was
    if (permanent && !source && isClaudeTab(next)) next = { path: next.path, permanent: true }
    if (permanent && !next.permanent) next = { ...next, permanent }
    const tabs = next === was ? t.tabs : t.tabs.map((x, i) => (i === at ? next : x))
    return { tabs: { tabs, active: path, recent: touch(t.recent, path) }, refused: false }
  }
  const fresh: Tab = { path, permanent: permanent || source === 'claude', ...(source && { source }) }
  if (!permanent) {
    const preview = t.tabs.findIndex((x) => !x.permanent)
    if (preview >= 0) {
      const gone = t.tabs[preview].path
      const tabs = t.tabs.map((x, i) => (i === preview ? fresh : x))
      return { tabs: { tabs, active: path, recent: touch(t.recent.filter((p) => p !== gone), path) }, refused: false }
    }
  }
  let tabs = [...t.tabs, fresh]
  let recent = touch(t.recent, path)
  if (tabs.length > MAX_TABS) {
    // A hidden tab goes first, so hidden tabs never hold the cap shut. A file Claude asks for may replace only the
    // oldest tab Claude opened: the owner's tabs are never closed for Claude.
    const hidden = t.tabs.find((x) => isHiddenTab(x) && !keep.pinned.includes(x.path) && !keep.dirty.includes(x.path))?.path ?? null
    const claudeVictim = hidden === null && source === 'claude' ? oldestClaudeTab(t, keep) : null
    const gone = hidden ?? (source === 'claude' ? claudeVictim : evictable(t, keep))
    if (gone === null) return { tabs: t, refused: true }
    tabs = tabs.filter((x) => x.path !== gone)
    recent = recent.filter((p) => p !== gone)
    if (hidden) return { tabs: { tabs, active: path, recent }, refused: false, closedHiddenTab: hidden }
    if (claudeVictim) return { tabs: { tabs, active: path, recent }, refused: false, closedClaudeTab: claudeVictim }
  }
  return { tabs: { tabs, active: path, recent }, refused: false }
}

/** Adds `path` as a permanent tab and leaves the active tab in front: a bridge open while the owner types in a note
 * with unsaved edits. A new tab goes first in `recent` (shown least recently); an existing one only stops being hidden. */
export function openTabInBackground(t: Tabs, path: string, keep: Protected, source?: 'claude'): OpenResult {
  const at = t.tabs.findIndex((x) => x.path === path)
  if (at >= 0) {
    const was = t.tabs[at]
    if (!isHiddenTab(was)) return { tabs: t, refused: false }
    return { tabs: { ...t, tabs: t.tabs.map((x, i) => (i === at ? shown(was) : x)), recent: [path, ...t.recent] }, refused: false }
  }
  const opened = openTab(t, path, true, keep, source)
  if (opened.refused) return opened
  const stays = t.active !== null && opened.tabs.tabs.some((x) => x.path === t.active)
  if (!stays) return opened
  const recent = [path, ...opened.tabs.recent.filter((p) => p !== path)]
  return { ...opened, tabs: { ...opened.tabs, active: t.active, recent } }
}

/** The least recently shown tab Claude opened that is not in front, pinned or dirty. */
function oldestClaudeTab(t: Tabs, keep: Protected): string | null {
  const order = [...t.tabs].sort((a, b) => t.recent.indexOf(a.path) - t.recent.indexOf(b.path))
  return order.find((x) => isClaudeTab(x) && x.path !== t.active && !keep.pinned.includes(x.path) && !keep.dirty.includes(x.path))?.path ?? null
}

/** The tab the cap closes: a preview tab first, otherwise the least recently shown permanent tab; never pinned or dirty. */
function evictable(t: Tabs, keep: Protected): string | null {
  const order = [...t.tabs].sort((a, b) => t.recent.indexOf(a.path) - t.recent.indexOf(b.path))
  const free = order.filter((x) => !keep.pinned.includes(x.path) && !keep.dirty.includes(x.path) && !isClaudeTab(x))
  return (free.find((x) => !x.permanent) ?? free[0])?.path ?? null
}

/** Makes a tab the owner's: the Claude mark and any hiding go and it becomes permanent (a double click on it). */
export const claimTab = (t: Tabs, path: string): Tabs =>
  t.tabs.some((x) => x.path === path && (isClaudeTab(x) || !x.permanent))
    ? { ...t, tabs: t.tabs.map((x) => (x.path === path ? { path: x.path, permanent: true } : x)) }
    : t

/** Makes an open tab permanent without changing the active one. */
export const promoteTab = (t: Tabs, path: string): Tabs =>
  t.tabs.some((x) => x.path === path && !x.permanent)
    ? { ...t, tabs: t.tabs.map((x) => (x.path === path ? { ...x, permanent: true } : x)) }
    : t

/** Drops the tabs in `gone` (closed, or files that no longer exist). When the active tab goes, the most recently shown
 *  remaining visible tab takes over; a hidden tab never does. */
export function dropTabs(t: Tabs, gone: ReadonlySet<string>): Tabs {
  if (!t.tabs.some((x) => gone.has(x.path))) return t
  const tabs = t.tabs.filter((x) => !gone.has(x.path))
  const visible = tabs.filter((x) => !isHiddenTab(x)).map((x) => x.path)
  const recent = t.recent.filter((p) => !gone.has(p) && visible.includes(p))
  const active = t.active !== null && !gone.has(t.active) ? t.active : (recent[recent.length - 1] ?? visible[0] ?? null)
  return { tabs, active, recent }
}

export const closeTab = (t: Tabs, path: string): Tabs => dropTabs(t, new Set([path]))

/** Hides a Claude tab instead of closing it and takes it out of `recent`. When it was active, the most recently shown
 *  visible tab takes over. */
export function hideTab(t: Tabs, path: string): Tabs {
  if (!t.tabs.some((x) => x.path === path && isClaudeTab(x) && !isHiddenTab(x))) return t
  const tabs = t.tabs.map((x): Tab => (x.path === path ? { ...x, hidden: true } : x))
  const recent = t.recent.filter((p) => p !== path)
  if (t.active !== path) return { ...t, tabs, recent }
  const open = tabs.filter((x) => !isHiddenTab(x)).map((x) => x.path)
  const active = [...recent].reverse().find((p) => open.includes(p)) ?? open[0] ?? null
  return { tabs, active, recent }
}

/** Takes the Claude mark (and any hiding) off a tab: the owner pinned the file and made it theirs. */
export function unmarkTab(t: Tabs, path: string): Tabs {
  if (!t.tabs.some((x) => x.path === path && isClaudeTab(x))) return t
  return { ...t, tabs: t.tabs.map((x) => (x.path === path ? { path: x.path, permanent: true } : x)) }
}

const closable = (x: Tab, keep: Protected) => !keep.pinned.includes(x.path) && !keep.dirty.includes(x.path) && !isClaudeTab(x)

/** Closes every tab except `path`, the pinned and dirty ones and the ones Claude opened. */
export const closeOthers = (t: Tabs, path: string, keep: Protected): Tabs =>
  dropTabs(t, new Set(t.tabs.filter((x) => x.path !== path && closable(x, keep)).map((x) => x.path)))

/** Closes every tab except the pinned and dirty ones and the ones Claude opened. */
export const closeAll = (t: Tabs, keep: Protected): Tabs =>
  dropTabs(t, new Set(t.tabs.filter((x) => closable(x, keep)).map((x) => x.path)))

/** Moves the tab `from` to where the tab `to` is. */
export function moveTab(t: Tabs, from: string, to: string): Tabs {
  const a = t.tabs.findIndex((x) => x.path === from)
  const b = t.tabs.findIndex((x) => x.path === to)
  if (a < 0 || b < 0 || a === b) return t
  const tabs = [...t.tabs]
  tabs.splice(b, 0, ...tabs.splice(a, 1))
  return { ...t, tabs }
}

export const toSaved = (t: Tabs): SavedTabs => ({ tabs: t.tabs, active: t.active })

/** Rebuilds tabs from storage: only files under `root`, and the active tab last in the recency order. A hidden tab
 * comes back hidden (a chip) and is never the active one. */
export function restoreTabs(saved: SavedTabs | undefined, root: string | null): Tabs {
  if (!saved || !root) return emptyTabs
  const tabs = saved.tabs.filter((x) => isUnder(root, x.path)).slice(0, MAX_TABS)
  const active = saved.active !== null && tabs.some((x) => x.path === saved.active && !isHiddenTab(x)) ? saved.active : null
  const recent = tabs.filter((x) => !isHiddenTab(x)).map((x) => x.path).filter((p) => p !== active)
  return { tabs, active, recent: active ? [...recent, active] : recent }
}

/** Gives every pinned file under `root` that has no tab a permanent one, after the open tabs and least recent, so
 *  pinned files show in the one tab strip. The active tab is left as it is. */
export function withPinnedTabs(t: Tabs, pinned: readonly string[], root: string | null): Tabs {
  if (!root) return t
  const add = pinned.filter((p, i) => pinned.indexOf(p) === i && isUnder(root, p) && !t.tabs.some((x) => x.path === p))
  if (add.length === 0) return t
  return { ...t, tabs: [...t.tabs, ...add.map((path) => ({ path, permanent: true }))], recent: [...add, ...t.recent] }
}
