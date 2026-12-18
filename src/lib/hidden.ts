/** Settings for hiding system junk files. The matching itself lives in src-tauri/src/hidden.rs. */

export interface HiddenCategory {
  id: string
  label: string
  examples: string
  defaultOn: boolean
}

/** Ids match the category table in hidden.rs. */
export const HIDDEN_CATEGORIES: HiddenCategory[] = [
  { id: 'macos', label: 'macOS', examples: '.DS_Store, ._*, .Spotlight-V100, .Trashes, .fseventsd, .localized', defaultOn: true },
  { id: 'windows', label: 'Windows', examples: 'Thumbs.db, desktop.ini', defaultOn: true },
  { id: 'swap', label: 'Editor swap and temp files', examples: '*.swp, *.swo, *~, .#*, *.tmp, *.bak', defaultOn: true },
  { id: 'caches', label: 'Python caches', examples: '__pycache__, *.pyc, .pytest_cache, .mypy_cache', defaultOn: true },
  { id: 'logs', label: 'Logs and lock files', examples: '*.log, *.lock', defaultOn: false },
]

export interface HiddenSettings {
  /** Category id to on/off. */
  categories: Record<string, boolean>
  /** One glob per line. */
  custom: string
  /** "Show hidden files in the tree": draw them dimmed instead of leaving them out. Display only. */
  showInTree: boolean
}

export interface HiddenSpec {
  categories: string[]
  custom: string[]
}

export const HIDDEN_KEY = 'margin.hidden.v1'
const MAX_CUSTOM_CHARS = 4000

export function defaultHidden(): HiddenSettings {
  return {
    categories: Object.fromEntries(HIDDEN_CATEGORIES.map((c) => [c.id, c.defaultOn])),
    custom: '',
    showInTree: false,
  }
}

/** Turns whatever was stored into valid settings; anything unusable falls back to the default for that field. */
export function parseHidden(raw: string | null): HiddenSettings {
  const base = defaultHidden()
  if (!raw) return base
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return base
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return base
  const { categories, custom, showInTree } = v as { categories?: unknown; custom?: unknown; showInTree?: unknown }
  if (typeof categories === 'object' && categories !== null && !Array.isArray(categories)) {
    for (const id of Object.keys(base.categories)) {
      const on = (categories as Record<string, unknown>)[id]
      if (typeof on === 'boolean') base.categories[id] = on
    }
  }
  if (typeof custom === 'string') base.custom = custom.slice(0, MAX_CUSTOM_CHARS)
  if (typeof showInTree === 'boolean') base.showInTree = showInTree
  return base
}

export const withCategory = (s: HiddenSettings, id: string, on: boolean): HiddenSettings =>
  id in s.categories ? { ...s, categories: { ...s.categories, [id]: on } } : s

export const withCustom = (s: HiddenSettings, custom: string): HiddenSettings => ({
  ...s,
  custom: custom.slice(0, MAX_CUSTOM_CHARS),
})

export const withShowInTree = (s: HiddenSettings, showInTree: boolean): HiddenSettings => ({ ...s, showInTree })

/** What the backend needs: enabled category ids and the non-blank custom lines. */
export function toSpec(s: HiddenSettings): HiddenSpec {
  return {
    categories: HIDDEN_CATEGORIES.filter((c) => s.categories[c.id]).map((c) => c.id),
    custom: s.custom.split('\n').map((l) => l.trim()).filter(Boolean),
  }
}

export const sameSpec = (a: HiddenSpec, b: HiddenSpec) => JSON.stringify(a) === JSON.stringify(b)

/** The "N hidden" note: null when nothing is held back. */
export function hiddenNote(count: number, revealed: boolean): string | null {
  if (count <= 0) return null
  return revealed ? `Showing ${count} hidden. Hide them again` : `${count} hidden. Show them`
}
