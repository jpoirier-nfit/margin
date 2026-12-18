import { emptyHistory, type History, type Place } from './history'

/** What one files pane remembers. The active pane's view lives at the top level of the app state. */
export interface PaneView {
  root: string | null
  recents: string[]
  /** the row last clicked in this pane, a file or a folder */
  cursor: string | null
  expanded: string[]
  history: History<Place>
}
export type PaneViews = Record<string, PaneView>

export const blankView = (recents: string[], root: string | null = null): PaneView => ({
  root, recents, cursor: null, expanded: [], history: emptyHistory,
})

/** The view of pane `id`: the live one when it is the active pane, else its stored snapshot. */
export const viewOfPane = (live: PaneView, active: string, panes: PaneViews, id: string, recents: string[]): PaneView =>
  id === active ? live : panes[id] ?? blankView(recents)

/** Stores the live view under the active pane and takes `target`'s view out of storage (or `fresh` when it has none). */
export function switchPane(live: PaneView, active: string, panes: PaneViews, target: string, fresh: PaneView): { panes: PaneViews; view: PaneView } {
  const { [target]: stored, ...rest } = panes
  return { panes: { ...rest, [active]: live }, view: stored ?? fresh }
}

export function withoutPane(panes: PaneViews, id: string): PaneViews {
  const { [id]: _gone, ...rest } = panes
  return rest
}

/** Folders strictly between `root` and `path`, outermost first; empty when `path` is outside `root`. */
export function foldersBetween(root: string, path: string): string[] {
  if (!path.startsWith(`${root}/`)) return []
  const out: string[] = []
  for (let i = path.indexOf('/', root.length + 1); i !== -1; i = path.indexOf('/', i + 1)) out.push(path.slice(0, i))
  return out
}

export const withFolders = (expanded: string[], folders: string[]): string[] => [
  ...expanded,
  ...folders.filter((f) => !expanded.includes(f)),
]

/** Longest tab title in characters, about the 220px a tab gets. */
export const MAX_TITLE = 30
const ELLIPSIS = '…'

const chars = (s: string) => [...s]
const withoutTrailingSlash = (p: string) => p.replace(/\/+$/, '') || '/'

/** `path` with the home folder shown as `~`. A path outside home, or any path while home is unknown, is unchanged. */
export function homeForm(path: string, home: string | null): string {
  const h = home ? withoutTrailingSlash(home) : ''
  if (h === '' || h === '/') return path
  if (path === h) return '~'
  return path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path
}

/** `s` cut to `max` characters with an ellipsis in its middle. */
function middleCut(s: string, max: number): string {
  const c = chars(s)
  if (c.length <= max) return s
  const keep = Math.max(max - 1, 2)
  const front = Math.ceil(keep / 2)
  return `${c.slice(0, front).join('')}${ELLIPSIS}${c.slice(c.length - (keep - front)).join('')}`
}

/** A path shortened to `max` characters: the head (`~` or `/` and the first folder) and the last folder whole,
 *  then the head alone, then the last folder cut in its own middle. */
function shorten(path: string, max = MAX_TITLE): string {
  if (chars(path).length <= max) return path
  const parts = path.split('/')
  const last = parts.pop() ?? ''
  const heads = parts.length > 2 ? [`${parts[0]}/${parts[1]}/${ELLIPSIS}/`, `${parts[0]}/${ELLIPSIS}/`] : [`${parts.join('/')}/`]
  const fit = heads.find((h) => chars(h + last).length <= max)
  if (fit) return fit + last
  const head = heads[heads.length - 1]
  return head + middleCut(last, max - chars(head).length)
}

/** The path a root is shown as, in `~` form and without a trailing slash; null for no root. */
const shownPath = (root: string | null, home: string | null) => (root ? homeForm(withoutTrailingSlash(root), home) : null)

/** The tab title of one files pane: its root in `~` form, shortened; "Files" when it has no root. */
export function treePaneTitle(root: string | null, home: string | null): string {
  const shown = shownPath(root, home)
  return shown === null ? 'Files' : shorten(shown)
}

/** The last `n` folders of a shown path; the whole path once `n` reaches the head. */
function tail(shown: string, n: number): string {
  const parts = shown.split('/')
  return n >= parts.length - 1 ? shown : `${parts[0]}/${ELLIPSIS}/${parts.slice(-n).join('/')}`
}

/** `tail(shown, n)` cut to `max` characters: the folder where the paths differ and the last folder each get a
 *  share, each cut in its own middle, so the part that tells the titles apart stays. */
function fitTail(shown: string, n: number, max: number): string {
  const whole = tail(shown, n)
  if (chars(whole).length <= max) return whole
  const parts = shown.split('/')
  const last = parts[parts.length - 1]
  const head = `${parts[0]}/${ELLIPSIS}/`
  if (n === 1) return head + middleCut(last, max - chars(head).length)
  const between = n > 2 ? `/${ELLIPSIS}/` : '/'
  const room = max - chars(head + between).length
  const lastRoom = Math.min(chars(last).length, Math.floor(room / 2))
  return head + middleCut(parts[parts.length - n], room - lastRoom) + between + middleCut(last, lastRoom)
}

/**
 * Titles for every files pane, in order, none longer than MAX_TITLE. Panes whose titles would be equal are told
 * apart: different roots show folders back from the end until the first one where they differ, and a told-apart
 * title too long keeps the folder that differs and the last one, both cut. A title that is still equal, for the same
 * root opened again or roots that differ only in a part that was cut, gets a counter, "(2)", "(3)", with the title
 * cut to leave it room. Panes with no root stay "Files".
 */
export function treePaneTitles(roots: (string | null)[], home: string | null): string[] {
  const key = JSON.stringify([home, roots])
  if (key !== lastTitles.key) lastTitles = { key, titles: computeTitles(roots, home) }
  return [...lastTitles.titles]
}

/** Every files tab asks for all titles on each render; the last answer is kept. */
let lastTitles: { key: string; titles: string[] } = { key: '', titles: [] }

function computeTitles(roots: (string | null)[], home: string | null): string[] {
  const shown = roots.map((r) => shownPath(r, home))
  const titles = roots.map((r) => treePaneTitle(r, home))
  const byTitle = new Map<string, number[]>()
  shown.forEach((s, i) => s !== null && byTitle.set(titles[i], [...(byTitle.get(titles[i]) ?? []), i]))
  for (const group of byTitle.values()) {
    if (group.length < 2) continue
    const distinct = [...new Set(group.map((i) => shown[i]!))]
    const depth = new Map<string, number>()
    for (const s of distinct) {
      const others = distinct.filter((o) => o !== s)
      let n = 1
      while (others.some((o) => tail(o, n) === tail(s, n)) && n < s.split('/').length) n++
      depth.set(s, n)
    }
    const label = (s: string, max: number) => (distinct.length > 1 ? fitTail(s, depth.get(s)!, max) : shorten(s, max))
    const seen = new Map<string, number>()
    for (const i of group) {
      const s = shown[i]!
      const title = label(s, MAX_TITLE)
      const count = (seen.get(title) ?? 0) + 1
      seen.set(title, count)
      const counter = ` (${count})`
      titles[i] = count > 1 ? label(s, MAX_TITLE - counter.length) + counter : title
    }
  }
  return titles
}
