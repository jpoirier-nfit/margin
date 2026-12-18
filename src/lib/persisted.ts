import type { RefSel, Selection } from './compare'
import { emptyHistory } from './history'
import { isTreePane, TREE_PANE } from './panes'
import type { PinsByRoot } from './pins'
import type { RootView, ViewsByRoot } from './roots'
import { MAX_TABS, type SavedTabs, type Tab } from './tabs'
import type { PaneView, PaneViews } from './treePanes'

/** Saved state comes from localStorage, which any older build may have written; check every field. */

type Raw = Record<string, unknown>

export const SYNC_INTERVALS = [1, 5, 15, 30]

export const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

function recordOf<T>(v: unknown, item: (x: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {}
  if (!isRecord(v)) return out
  for (const [k, x] of Object.entries(v)) {
    // A saved "__proto__" key would set the record's prototype instead of adding an entry.
    if (k === '__proto__') continue
    const ok = item(x)
    if (ok !== null) out[k] = ok
  }
  return out
}

/** Parses a localStorage value, or `{}` when it is missing or not a JSON object. */
export function readJson(raw: string | null): Raw {
  try {
    const v: unknown = JSON.parse(raw ?? '{}')
    return isRecord(v) ? v : {}
  } catch {
    return {}
  }
}

function refSel(v: unknown): RefSel | null {
  if (!isRecord(v)) return null
  if (v.kind === 'worktree' || v.kind === 'reviewed') return { kind: v.kind }
  if (v.kind === 'rev' && typeof v.value === 'string') return { kind: 'rev', value: v.value }
  return null
}

function selection(v: unknown): Selection | null {
  if (!isRecord(v)) return null
  const base = refSel(v.base)
  const compare = refSel(v.compare)
  if (!base || !compare || (v.mode !== 'since_fork' && v.mode !== 'direct')) return null
  return { base, compare, mode: v.mode }
}

export interface SavedGit {
  selections: Record<string, Selection>
  reviewed: Record<string, string>
  autoSync: boolean
  syncMinutes: number
  sideBySide: boolean
}

/**
 * Auto-sync is stored as `autoSyncOptIn`. Builds before it saved `autoSync: true` for everyone
 * whether they chose it or not, so that key is ignored and auto-sync starts off.
 */
export function loadGit(v: Raw): SavedGit {
  const minutes = typeof v.syncMinutes === 'number' && SYNC_INTERVALS.includes(v.syncMinutes) ? v.syncMinutes : 5
  return {
    selections: recordOf(v.selections, selection),
    reviewed: recordOf(v.reviewed, str),
    autoSync: v.autoSyncOptIn === true,
    syncMinutes: minutes,
    sideBySide: bool(v.sideBySide, false),
  }
}

export const saveGit = (s: SavedGit) => ({
  selections: s.selections,
  reviewed: s.reviewed,
  autoSyncOptIn: s.autoSync,
  syncMinutes: s.syncMinutes,
  sideBySide: s.sideBySide,
})

export interface SavedApp {
  root: string | null
  recents: string[]
  selected: string | null
  respectIgnore: boolean
  expanded: string[]
  pinsByRoot: PinsByRoot
  viewsByRoot: ViewsByRoot
  tabsByRoot: Record<string, SavedTabs>
  cursor: string | null
  activePane: string
  panes: PaneViews
}

function rootView(v: unknown): RootView | null {
  return isRecord(v) ? { selected: str(v.selected), expanded: strings(v.expanded) } : null
}

/** Open tabs of one root: valid paths only, no repeats, at most MAX_TABS, and an active tab that is open. */
export function savedTabs(v: unknown): SavedTabs | null {
  if (!isRecord(v) || !Array.isArray(v.tabs)) return null
  const tabs: Tab[] = []
  for (const x of v.tabs) {
    if (!isRecord(x) || typeof x.path !== 'string' || x.path === '' || tabs.some((t) => t.path === x.path)) continue
    if (x.source === 'claude') tabs.push({ path: x.path, permanent: true, source: 'claude', ...(x.hidden === true && { hidden: true as const }) })
    else tabs.push({ path: x.path, permanent: x.permanent === true })
  }
  const kept = tabs.slice(0, MAX_TABS)
  const active = typeof v.active === 'string' && kept.some((t) => t.path === v.active) ? v.active : null
  return { tabs: kept, active }
}

/** Back/forward history is per session, so a stored pane starts with an empty one. */
function paneView(v: unknown): PaneView | null {
  if (!isRecord(v)) return null
  return { root: str(v.root), recents: strings(v.recents), cursor: str(v.cursor), expanded: strings(v.expanded), history: emptyHistory }
}

export function loadApp(v: Raw): SavedApp {
  const activePane = typeof v.activePane === 'string' && isTreePane(v.activePane) ? v.activePane : TREE_PANE
  const panes = recordOf(v.panes, paneView)
  for (const id of Object.keys(panes)) if (id === activePane || !isTreePane(id)) delete panes[id]
  return {
    root: str(v.root),
    recents: strings(v.recents),
    selected: str(v.selected),
    respectIgnore: bool(v.respectIgnore, true),
    expanded: strings(v.expanded),
    pinsByRoot: recordOf(v.pinsByRoot, (x) => (Array.isArray(x) ? strings(x) : null)),
    viewsByRoot: recordOf(v.viewsByRoot, rootView),
    tabsByRoot: recordOf(v.tabsByRoot, savedTabs),
    cursor: str(v.cursor),
    activePane,
    panes,
  }
}
