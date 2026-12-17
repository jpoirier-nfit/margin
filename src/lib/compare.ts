import type { Compare, GitInfo } from './api'

export type RefSel =
  | { kind: 'rev'; value: string }
  | { kind: 'worktree' }
  | { kind: 'reviewed' }

export type Mode = 'since_fork' | 'direct'

export interface Selection {
  base: RefSel
  compare: RefSel
  mode: Mode
}

export interface Resolved {
  base: string
  compare: string | null
  sinceFork: boolean
}

const stripRemote = (name: string, remotes: string[]) => {
  for (const r of remotes) if (name.startsWith(`${r}/`)) return name.slice(r.length + 1)
  return name
}

export const rev = (value: string): RefSel => ({ kind: 'rev', value })

export function defaultSelection(info: GitInfo): Selection {
  const def = info.default_branch
  const onDefault =
    !def || !info.current || stripRemote(info.current, info.remotes) === stripRemote(def, info.remotes)
  return {
    base: rev(onDefault || !def ? 'HEAD' : def),
    compare: { kind: 'worktree' },
    mode: 'since_fork',
  }
}

export function resolveSelection(sel: Selection, reviewedSha: string | null): Resolved | { error: string } {
  const one = (r: RefSel, role: string): string | null | { error: string } => {
    if (r.kind === 'worktree') return role === 'base' ? { error: 'The working tree can only be the compare side.' } : null
    if (r.kind === 'reviewed') {
      if (!reviewedSha) return { error: 'No commit has been marked reviewed yet.' }
      return reviewedSha
    }
    const v = r.value.trim()
    return v ? v : { error: `Pick a ${role} revision.` }
  }
  const base = one(sel.base, 'base')
  if (base !== null && typeof base === 'object') return base
  const compare = one(sel.compare, 'compare')
  if (compare !== null && typeof compare === 'object') return compare
  return { base: base as string, compare, sinceFork: sel.mode === 'since_fork' }
}

export function refLabel(r: RefSel, reviewedSha: string | null): string {
  if (r.kind === 'worktree') return 'your working tree'
  if (r.kind === 'reviewed') {
    return reviewedSha ? `the last reviewed commit (${reviewedSha.slice(0, 7)})` : 'the last reviewed commit'
  }
  return r.value === 'HEAD' ? 'the current commit' : r.value
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function describeCompare(sel: Selection, result: Compare | null, reviewedSha: string | null): string {
  const b = refLabel(sel.base, reviewedSha)
  const c = refLabel(sel.compare, reviewedSha)
  const lead = sel.mode === 'since_fork'
    ? `What ${c} changed since it branched from ${b}`
    : `The exact difference between ${b} and ${c}`
  if (result && result.compare_sha !== null && result.compare_sha === result.base_sha) {
    return `No difference: ${b} and ${c} are the same commit`
  }
  if (!result || result.files.length === 0) return `${lead}: nothing yet`
  return `${lead}: ${plural(result.files.length, 'file')}, +${result.added} \u2212${result.deleted}`
}

export const sameRef = (a: RefSel, b: RefSel) =>
  a.kind === b.kind && (a.kind !== 'rev' || a.value === (b as typeof a).value)
