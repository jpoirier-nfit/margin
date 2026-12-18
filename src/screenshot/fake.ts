// Sample project for README screenshots. Every name and number here is made up.
export const ROOT = '/Users/demo/harbor-app'
/** The repos scene opens a folder that is not a repository but holds some. */
const FETCH_ERROR = new URLSearchParams(location.search).get('scene') === 'fetcherror'
const NO_REPO = new URLSearchParams(location.search).get('scene') === 'repos'
const NESTED_REPOS = [
  { path: `${ROOT}/services/billing`, name: 'billing' },
  { path: `${ROOT}/services/mailer`, name: 'mailer' },
  { path: `${ROOT}/web/storefront`, name: 'storefront' },
]
export const SELECTED = `${ROOT}/docs/launch-plan.md`
export const NOTE = `${ROOT}/docs/meeting-notes.md`

interface FakeFile {
  size: number
  ageMin: number
  git?: 'new' | 'modified'
  text?: string
}

/** The file the AI annotates in the panectl scene. */
const API_TS = `import { cached } from './cache'

const BASE_URL = 'https://api.example.com/v1'

export interface Plan {
  id: string
  name: string
  priceCents: number
}

export async function fetchPlans(): Promise<Plan[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(\`\${BASE_URL}/plans\`)
    if (res.ok) return cached('plans', await res.json())
    if (res.status < 500) break
  }
  throw new Error('Could not load plans')
}

export function formatPrice(cents: number): string {
  return \`$\${(cents / 100).toFixed(2)}\`
}
`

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

## Notes for reviewers

The header work touches every page, so a reviewer should look at the mobile menu first and the desktop layout second. The pricing page is new and stands alone, which keeps the risk of a regression low. Copy on the pricing page is placeholder until the final pass, so please do not flag wording yet.

Colours now come from one theme file. Each token keeps its old name, so a page that was not touched should look the same as before; if one does not, that is a bug worth a comment.

### Theme tokens

\`\`\`ts
export const theme = { background: '#12151a', panel: '#181c23', accent: '#5aa2ff', border: '#2a303a', text: '#d7dce4', muted: '#8a93a2', danger: '#e5484d', success: '#4cc38a' }
\`\`\`

### Analytics events

| Event | Fired when | Properties | Owner | Status |
|---|---|---|---|---|
| \`header_menu_open\` | the mobile menu opens | \`source\`, \`viewport_width\` | Priya | ready |
| \`pricing_plan_select\` | a plan card is chosen | \`plan\`, \`billing_period\`, \`position\` | Marcus | needs review |
| \`pricing_cta_click\` | the call to action is pressed | \`plan\`, \`variant\` | Marcus | needs review |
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
  'src/lib/api.ts': { size: 2_640, ageMin: 95, text: API_TS },
  'assets/hero.png': { size: 412_000, ageMin: 130 },
  'src/components/Sidebar.tsx': { size: 1_930, ageMin: 190 },
  'assets/product-demo.mp4': { size: 8_400_000, ageMin: 240 },
  'tests/home.test.ts': { size: 1_120, ageMin: 330 },
  'package.json': { size: 780, ageMin: 520 },
  'README.md': { size: 2_050, ageMin: 1_600 },
  '.DS_Store': { size: 6_148, ageMin: 2 },
  'docs/.DS_Store': { size: 6_148, ageMin: 4 },
  'assets/Thumbs.db': { size: 18_432, ageMin: 20 },
  'src/__pycache__/build.cpython-312.pyc': { size: 3_212, ageMin: 35 },
}

/** Stand-in for the backend's default hide filter: the junk files in FILES. */
const isJunk = (rel: string) => /(^|\/)(\.DS_Store|Thumbs\.db|__pycache__)(\/|$)/.test(rel)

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
    hidden: isJunk(rel),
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

const branch = (name: string, remote: boolean, over: Record<string, unknown> = {}) => ({
  name, remote, current: false, upstream: null, ahead: 0, behind: 0, gone: false,
  sha: 'c0ffee1', date: now() - 7_200, subject: 'Tidy spacing in the footer', ...over,
})

const GIT_INFO = {
  is_repo: true,
  head_sha: '4f2a9c1e07d35b6a8c1d0e9f7a6b5c4d3e2f1a09',
  head_label: 'feature/pricing-page',
  current: 'feature/pricing-page',
  default_branch: 'origin/main',
  branches: [
    branch('feature/pricing-page', false, { current: true, upstream: 'origin/feature/pricing-page', ahead: 2, subject: 'Add the three plan cards' }),
    branch('main', false, { upstream: 'origin/main', behind: 3, subject: 'Merge pull request #41 from header-refresh' }),
    branch('fix/footer-links', false, { upstream: 'origin/fix/footer-links', gone: true, subject: 'Point the footer links at the new docs' }),
    branch('origin/main', true, { subject: 'Merge pull request #44 from analytics-events' }),
    branch('origin/feature/pricing-page', true, { subject: 'Draft the pricing copy' }),
    branch('origin/release/2.4', true, { subject: 'Bump the version to 2.4.0' }),
  ],
  tags: ['v2.3.0', 'v2.4.0-rc1'],
  remotes: ['origin'],
  remote_urls: [{ name: 'origin', url: 'git@example.com:demo/site.git' }],
  last_fetch: now() - 540,
}

const COMPARE = {
  base_sha: '9d1b7e3a5c2f4086b1a7e93d5c0f2a41b8e6d7c3',
  compare_sha: null,
  hidden_files: [
    { path: '.DS_Store', old_path: null, status: 'added', added: null, deleted: null, binary: true },
    { path: 'assets/Thumbs.db', old_path: null, status: 'added', added: null, deleted: null, binary: true },
  ],
  files: [
    { path: 'src/components/Header.tsx', old_path: null, status: 'modified', added: 18, deleted: 6, binary: false },
    { path: 'src/pages/Home.tsx', old_path: null, status: 'modified', added: 9, deleted: 3, binary: false },
    { path: 'src/pages/Pricing.tsx', old_path: null, status: 'added', added: 142, deleted: 0, binary: false },
    { path: 'src/styles/theme.css', old_path: null, status: 'modified', added: 24, deleted: 11, binary: false },
    { path: 'src/components/Nav.tsx', old_path: 'src/components/Menu.tsx', status: 'renamed', added: 4, deleted: 4, binary: false },
    { path: 'src/components/LegacyBanner.tsx', old_path: null, status: 'deleted', added: 0, deleted: 37, binary: false },
    { path: 'assets/hero.png', old_path: null, status: 'modified', added: null, deleted: null, binary: true },
  ],
  added: 197,
  deleted: 61,
}

const HEADER_DIFF = `diff --git a/src/components/Header.tsx b/src/components/Header.tsx
index 3b1c2d4..8e7f6a5 100644
--- a/src/components/Header.tsx
+++ b/src/components/Header.tsx
@@ -1,12 +1,16 @@
 import { useState } from 'react'
 import { Logo } from './Logo'
+import { MobileMenu } from './MobileMenu'

 export function Header() {
-  const links = ['Home', 'About', 'Contact']
+  const [open, setOpen] = useState(false)
+  const links = ['Home', 'Pricing', 'About', 'Contact']
   return (
     <header className="header">
       <Logo />
-      <nav>{links.map((l) => <a key={l}>{l}</a>)}</nav>
+      <nav className="wide">{links.map((l) => <a key={l}>{l}</a>)}</nav>
+      <button className="burger" onClick={() => setOpen(!open)}>Menu</button>
+      {open && <MobileMenu links={links} />}
     </header>
   )
 }
@@ -30,7 +34,9 @@ export function HeaderSkeleton() {
   return (
     <header className="header">
-      <div className="pulse" />
+      <div className="pulse" aria-hidden="true" />
+      <div className="pulse short" aria-hidden="true" />
     </header>
   )
 }
`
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
    case 'web_pane_probe':
      return new URLSearchParams(location.search).get('scene') !== 'web-down'
    case 'home_dir':
      return ROOT.slice(0, ROOT.lastIndexOf('/'))
    case 'list_dir':
      return listDir(String(args.path))
    case 'recent_files':
    {
      const all = Object.keys(FILES).map((f) => entry(f, false)).sort((a, b) => b.mtime - a.mtime)
      return { files: args.revealHidden ? all : all.filter((e) => !e.hidden), hidden: all.filter((e) => e.hidden).length }
    }
    case 'set_hidden_patterns':
      return null
    case 'git_status':
      return Object.fromEntries(
        Object.entries(FILES).filter(([rel, f]) => f.git && !isJunk(rel)).map(([rel, f]) => [abs(rel), f.git]),
      )
    case 'stat_path': {
      const rel = String(args.path).slice(ROOT.length + 1)
      return entry(rel, false)
    }
    case 'read_text': {
      const rel = String(args.path).slice(ROOT.length + 1)
      const text = FILES[rel]?.text ?? ''
      return { content: text, truncated: false, size: text.length, binary: false, lossy: false, mtime_ms: 0 }
    }
    case 'search_names':
      return searchNames(String(args.query))
    case 'search_contents':
      return searchContents(String(args.query), Boolean(args.caseSensitive))
    case 'save_note':
      return now()
    case 'git_repo_root':
      return NO_REPO ? null : ROOT
    case 'git_repos_under':
      return { repos: NO_REPO ? NESTED_REPOS : [], truncated: false }
    case 'git_fingerprint':
      return 'fingerprint'
    case 'git_info':
      return GIT_INFO
    case 'git_compare':
      return COMPARE
    case 'git_file_diff':
      return String(args.path) === 'src/components/Header.tsx' ? HEADER_DIFF : ''
    case 'git_fetch':
      if (FETCH_ERROR) {
        return Promise.reject({
          kind: 'auth_required',
          message: "Can't sync: this remote needs a login that Margin can't ask for.",
          hint: 'Run `git fetch` once in a terminal to store the login, or switch the remote to SSH: `git remote set-url origin git@github.com:example/demo.git`.',
          raw: "fatal: could not read Password for 'https://***@example.com': terminal prompts disabled",
        })
      }
      return null
    case 'git_auth_test':
      return { ok: true, detail: 'token present' }
    case 'update_status':
      return null
    case 'file_ops_move': {
      const dest = String(args.destDir)
      return {
        kind: 'move',
        items: (args.sources as string[]).map((from) => ({ from, to: `${dest}/${nameOf(from)}`, outcome: 'done', replaced: null })),
      }
    }
    default:
      return null
  }
}

/** Sidebar folders open in the screenshot. */
export const EXPANDED = ['src', 'src/components', 'src/pages', 'docs'].map(abs)

/** Files shown as pinned tabs in the pins and light scenes. */
export const PINNED = [`${ROOT}/docs/meeting-notes.md`, `${ROOT}/docs/launch-plan.md`, `${ROOT}/docs/old-draft.md`]
