// Sample project for README screenshots. Every name and number here is made up.
export const ROOT = '/Users/demo/harbor-app'
export const SELECTED = `${ROOT}/docs/launch-plan.md`
export const NOTE = `${ROOT}/docs/meeting-notes.md`

interface FakeFile {
  size: number
  ageMin: number
  git?: 'new' | 'modified'
  text?: string
}

const LAUNCH_PLAN = `# Launch plan

The pricing page and the new header ship together on **Thursday**. Everything below was updated by the assistant this morning.

## What changed today

- Rebuilt the header with a compact mobile menu
- Added a **Pricing** page with three plans
- Moved colours into one theme file

## Checklist

- [x] Header redesign
- [x] Pricing page
- [ ] Review analytics events
- [ ] Final copy pass

## Rollout

| Step | Owner | When |
|---|---|---|
| Staging review | Priya | Wed |
| Customer preview | Marcus | Wed |
| Public launch | Everyone | Thu |

> Keep the first release small. Anything risky waits for the next one.
`

const FILES: Record<string, FakeFile> = {
  'docs/launch-plan.md': { size: 1_240, ageMin: 1, git: 'modified', text: LAUNCH_PLAN },
  'src/pages/Home.tsx': { size: 3_480, ageMin: 3, git: 'modified' },
  'src/components/Header.tsx': { size: 2_210, ageMin: 12, git: 'modified' },
  'src/pages/Pricing.tsx': { size: 4_960, ageMin: 18, git: 'new' },
  'src/styles/theme.css': { size: 1_870, ageMin: 30, git: 'modified' },
  'docs/meeting-notes.md': {
    size: 520, ageMin: 45, git: 'new',
    text: '# Monday sync\n\n- Pricing page copy needs a second pass\n- Priya owns the staging review\n- **Decision:** ship the header first, pricing second\n\n## To ask\n\n1. Do we need a dark theme on launch day?\n2. Who signs off on the analytics events?\n',
  },
  'data/signups.csv': { size: 48_200, ageMin: 62 },
  'src/lib/api.ts': { size: 2_640, ageMin: 95 },
  'assets/hero.png': { size: 412_000, ageMin: 130 },
  'src/components/Sidebar.tsx': { size: 1_930, ageMin: 190 },
  'assets/product-demo.mp4': { size: 8_400_000, ageMin: 240 },
  'tests/home.test.ts': { size: 1_120, ageMin: 330 },
  'package.json': { size: 780, ageMin: 520 },
  'README.md': { size: 2_050, ageMin: 1_600 },
}

const now = () => Date.now() / 1000
const abs = (rel: string) => `${ROOT}/${rel}`
const nameOf = (p: string) => p.split('/').pop() ?? p

function dirs(): string[] {
  const set = new Set<string>()
  for (const rel of Object.keys(FILES)) {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'))
  }
  return [...set]
}

function entry(rel: string, isDir: boolean) {
  const f = FILES[rel]
  return {
    name: nameOf(rel),
    path: abs(rel),
    is_dir: isDir,
    size: isDir ? 0 : f.size,
    mtime: isDir ? now() - 3_600 : now() - f.ageMin * 60,
    git: isDir ? null : (f.git ?? null),
  }
}

function listDir(path: string) {
  const rel = path === ROOT ? '' : path.slice(ROOT.length + 1)
  const inside = (r: string) => (rel ? r.startsWith(`${rel}/`) : true)
  const childOf = (r: string) => r.slice(rel ? rel.length + 1 : 0)
  const out = [
    ...dirs().filter((d) => inside(d) && !childOf(d).includes('/')).map((d) => entry(d, true)),
    ...Object.keys(FILES).filter((f) => inside(f) && !childOf(f).includes('/')).map((f) => entry(f, false)),
  ]
  return out.sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name))
}

const SNIPPETS: Record<string, string[]> = {
  'src/components/Header.tsx': ['export function Header() {', '  // The header collapses into a menu on small screens', '  return <header className="header">...</header>'],
  'src/pages/Home.tsx': ['import { Header } from "../components/Header"', '<Header sticky />'],
  'docs/launch-plan.md': ['The pricing page and the new header ship together on **Thursday**.', '- Rebuilt the header with a compact mobile menu', '- [x] Header redesign'],
  'src/styles/theme.css': ['.header { background: var(--surface); }'],
}

function fuzzy(query: string, text: string): boolean {
  let i = 0
  for (const c of text.toLowerCase()) if (c === query[i]) i++
  return i === query.length
}

function searchNames(query: string) {
  const q = query.toLowerCase().replace(/\s/g, '')
  const all = [...dirs().map((d) => ({ rel: d, dir: true })), ...Object.keys(FILES).map((f) => ({ rel: f, dir: false }))]
  return all
    .filter((x) => fuzzy(q, x.rel))
    .map((x) => ({
      path: abs(x.rel), name: nameOf(x.rel), rel_path: x.rel, is_dir: x.dir,
      score: nameOf(x.rel).toLowerCase().includes(q) ? 100 : 10,
    }))
    .sort((a, b) => b.score - a.score || a.rel_path.localeCompare(b.rel_path))
}

function searchContents(query: string, caseSensitive: boolean) {
  const q = caseSensitive ? query : query.toLowerCase()
  return Object.entries(SNIPPETS).flatMap(([rel, lines]) =>
    lines.flatMap((line, i) => {
      const at = (caseSensitive ? line : line.toLowerCase()).indexOf(q)
      if (at < 0) return []
      const lead = line.length - line.trimStart().length
      const snippet = line.trim()
      return [{
        path: abs(rel), rel_path: rel, line: i + 1, col_start: at - lead, col_end: at - lead + q.length, snippet,
      }]
    }),
  )
}

export function handler(cmd: string, payload?: unknown): unknown {
  const args = (payload ?? {}) as Record<string, unknown>
  switch (cmd) {
    case 'canonicalize_path':
      return args.path
    case 'list_dir':
      return listDir(String(args.path))
    case 'recent_files':
      return Object.keys(FILES).map((f) => entry(f, false)).sort((a, b) => b.mtime - a.mtime)
    case 'git_status':
      return Object.fromEntries(
        Object.entries(FILES).filter(([, f]) => f.git).map(([rel, f]) => [abs(rel), f.git]),
      )
    case 'stat_path': {
      const rel = String(args.path).slice(ROOT.length + 1)
      return entry(rel, false)
    }
    case 'read_text': {
      const rel = String(args.path).slice(ROOT.length + 1)
      const text = FILES[rel]?.text ?? ''
      return { content: text, truncated: false, size: text.length, binary: false }
    }
    case 'search_names':
      return searchNames(String(args.query))
    case 'search_contents':
      return searchContents(String(args.query), Boolean(args.caseSensitive))
    case 'save_note':
      return now()
    case 'git_info':
      return { is_repo: false, head_sha: '', head_label: '', current: null, default_branch: null, branches: [], tags: [], remotes: [], last_fetch: null }
    case 'update_status':
      return null
    default:
      return null
  }
}

/** Sidebar folders open in the screenshot. */
export const EXPANDED = ['src', 'src/components', 'src/pages', 'docs'].map(abs)
