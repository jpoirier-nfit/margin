export const MAX_TABS = 20

/** One open file. A preview tab (`permanent` false) is replaced by the next single-click open. */
export interface Tab {
  path: string
  permanent: boolean
  /** Set when Claude's bridge opened the file: the tab behaves as pinned and shows a mark. */
  source?: 'claude'
}

export const isClaudeTab = (x: Tab) => x.source === 'claude'

export interface Tabs {
  tabs: Tab[]
  /** The tab whose file the viewer shows; null when none is open. */
  active: string | null
  /** Paths from least to most recently shown. Per session; decides which tab the cap closes. */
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
  /** The tab cap is reached and every tab is pinned or dirty, so nothing was opened. */
  refused: boolean
  /** A tab Claude opened was closed to make room for another one Claude asked for. */
  closedClaudeTab?: string
}

/** Whether `p` is a file under `root`; the disk root `/` holds every other absolute path. */
export const isUnder = (root: string, p: string) => (root === '/' ? p.startsWith('/') && p !== '/' : p.startsWith(`${root}/`))

const touch = (recent: string[], path: string) => [...recent.filter((p) => p !== path), path]

/** Opens `path`: activates its tab, promoting it when `permanent`, or adds one. A new preview replaces the old preview.
 * A tab `source` marks is only set on a new tab; opening an existing file again just activates it. */
export function openTab(t: Tabs, path: string, permanent: boolean, keep: Protected, source?: 'claude'): OpenResult {
  const at = t.tabs.findIndex((x) => x.path === path)
  if (at >= 0) {
    const tabs = permanent && !t.tabs[at].permanent ? t.tabs.map((x, i) => (i === at ? { ...x, permanent } : x)) : t.tabs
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
    const victim = evictable(t, keep)
    // A file Claude asks for replaces the oldest tab Claude opened rather than failing out of sight.
    const claudeVictim = victim === null && source === 'claude' ? oldestClaudeTab(t, keep) : null
    if (victim === null && claudeVictim === null) return { tabs: t, refused: true }
    const gone = victim ?? claudeVictim
    tabs = tabs.filter((x) => x.path !== gone)
    recent = recent.filter((p) => p !== gone)
    if (claudeVictim) return { tabs: { tabs, active: path, recent }, refused: false, closedClaudeTab: claudeVictim }
  }
  return { tabs: { tabs, active: path, recent }, refused: false }
}

/** The least recently shown tab Claude opened that is neither pinned nor dirty. */
function oldestClaudeTab(t: Tabs, keep: Protected): string | null {
  const order = [...t.tabs].sort((a, b) => t.recent.indexOf(a.path) - t.recent.indexOf(b.path))
  return order.find((x) => isClaudeTab(x) && !keep.pinned.includes(x.path) && !keep.dirty.includes(x.path))?.path ?? null
}

/** The tab the cap closes: a preview tab first, otherwise the least recently shown permanent tab; never pinned or dirty. */
function evictable(t: Tabs, keep: Protected): string | null {
  const order = [...t.tabs].sort((a, b) => t.recent.indexOf(a.path) - t.recent.indexOf(b.path))
  const free = order.filter((x) => !keep.pinned.includes(x.path) && !keep.dirty.includes(x.path) && !isClaudeTab(x))
  return (free.find((x) => !x.permanent) ?? free[0])?.path ?? null
}

/** Makes an open tab permanent without changing the active one. */
export const promoteTab = (t: Tabs, path: string): Tabs =>
  t.tabs.some((x) => x.path === path && !x.permanent)
    ? { ...t, tabs: t.tabs.map((x) => (x.path === path ? { ...x, permanent: true } : x)) }
    : t

/** Drops the tabs in `gone` (closed, or files that no longer exist). When the active tab goes, the most recently shown remaining tab takes over. */
export function dropTabs(t: Tabs, gone: ReadonlySet<string>): Tabs {
  if (!t.tabs.some((x) => gone.has(x.path))) return t
  const tabs = t.tabs.filter((x) => !gone.has(x.path))
  const recent = t.recent.filter((p) => !gone.has(p) && tabs.some((x) => x.path === p))
  const active = t.active !== null && !gone.has(t.active) ? t.active : (recent[recent.length - 1] ?? tabs[0]?.path ?? null)
  return { tabs, active, recent }
}

export const closeTab = (t: Tabs, path: string): Tabs => dropTabs(t, new Set([path]))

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

/** Rebuilds tabs from storage: only files under `root`, and the active tab last in the recency order. */
export function restoreTabs(saved: SavedTabs | undefined, root: string | null): Tabs {
  if (!saved || !root) return emptyTabs
  const tabs = saved.tabs.filter((x) => isUnder(root, x.path)).slice(0, MAX_TABS)
  const active = saved.active !== null && tabs.some((x) => x.path === saved.active) ? saved.active : null
  const recent = tabs.map((x) => x.path).filter((p) => p !== active)
  return { tabs, active, recent: active ? [...recent, active] : recent }
}
