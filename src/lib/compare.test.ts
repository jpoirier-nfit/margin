import { describe, expect, it } from 'vitest'
import type { Compare, GitInfo } from './api'
import { defaultSelection, describeCompare, resolveSelection, rev, type Selection } from './compare'

const info = (over: Partial<GitInfo>): GitInfo => ({
  is_repo: true, head_sha: 'abc', head_label: 'x', current: 'feature/x', default_branch: 'origin/main',
  branches: [], tags: [], remotes: ['origin'], remote_urls: [], last_fetch: null, ...over,
})

describe('defaultSelection', () => {
  it('compares a feature branch against the default branch', () => {
    expect(defaultSelection(info({}))).toEqual({ base: rev('origin/main'), compare: { kind: 'worktree' }, mode: 'since_fork' })
  })
  it('uses HEAD when on the default branch, ignoring the remote prefix', () => {
    expect(defaultSelection(info({ current: 'main' })).base).toEqual(rev('HEAD'))
    expect(defaultSelection(info({ current: 'main', default_branch: 'main' })).base).toEqual(rev('HEAD'))
  })
  it('uses HEAD with no default branch', () => {
    expect(defaultSelection(info({ default_branch: null })).base).toEqual(rev('HEAD'))
  })
  it('uses HEAD when detached', () => {
    expect(defaultSelection(info({ current: null })).base).toEqual(rev('HEAD'))
  })
})

const sel = (over: Partial<Selection> = {}): Selection => ({
  base: rev('origin/main'), compare: { kind: 'worktree' }, mode: 'since_fork', ...over,
})

describe('resolveSelection', () => {
  it('resolves revs and the working tree', () => {
    expect(resolveSelection(sel(), null)).toEqual({ base: 'origin/main', compare: null, sinceFork: true })
    expect(resolveSelection(sel({ compare: rev('v1'), mode: 'direct' }), null)).toEqual({ base: 'origin/main', compare: 'v1', sinceFork: false })
  })
  it('uses the reviewed sha', () => {
    expect(resolveSelection(sel({ base: { kind: 'reviewed' } }), 'deadbeef')).toEqual({ base: 'deadbeef', compare: null, sinceFork: true })
  })
  it('errors when nothing has been reviewed', () => {
    expect(resolveSelection(sel({ base: { kind: 'reviewed' } }), null)).toHaveProperty('error')
  })
  it('errors on a working-tree base and on an empty revision', () => {
    expect(resolveSelection(sel({ base: { kind: 'worktree' } }), null)).toHaveProperty('error')
    expect(resolveSelection(sel({ base: rev('  ') }), null)).toHaveProperty('error')
  })
})

const result = (over: Partial<Compare> = {}): Compare => ({
  base_sha: 'a1', compare_sha: null, files: [], hidden_files: [], added: 0, deleted: 0, ...over,
})
const file = { path: 'a', old_path: null, status: 'modified' as const, added: 1, deleted: 1, binary: false }

describe('describeCompare', () => {
  it('describes since-fork against the working tree', () => {
    const r = result({ files: [file, file, file], added: 12, deleted: 4 })
    expect(describeCompare(sel(), r, null)).toBe('What your working tree changed since it branched from origin/main: 3 files, +12 \u22124')
  })
  it('describes a direct comparison with named labels', () => {
    const s = sel({ base: rev('HEAD'), compare: { kind: 'reviewed' }, mode: 'direct' })
    const r = result({ compare_sha: 'b2', files: [file], added: 1, deleted: 0 })
    expect(describeCompare(s, r, 'abc1234def')).toBe('The exact difference between the current commit and the last reviewed commit (abc1234): 1 file, +1 \u22120')
  })
  it('says nothing yet when no files changed', () => {
    expect(describeCompare(sel(), result(), null)).toBe('What your working tree changed since it branched from origin/main: nothing yet')
    expect(describeCompare(sel(), null, null)).toContain('nothing yet')
  })
  it('says there is no difference for the same commit', () => {
    const s = sel({ compare: rev('main') })
    expect(describeCompare(s, result({ compare_sha: 'a1' }), null)).toBe('No difference: origin/main and main are the same commit')
  })
})
