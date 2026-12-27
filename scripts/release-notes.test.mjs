import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { INSTALL, notesFor, previousTag, releaseNotes } from './release-notes.mjs'

// One `git log` record as notesFor asks for it: hash, parents, subject, body.
const record = (hash, parents, subject, body = '') => `${[hash, parents, subject, body].join('\x1f')}\x1e\n`
const pr = (hash, parent, number, branch, title) =>
  record(hash, `${parent} side${number}`, `Merge pull request #${number} from jpoirier-nfit/${branch}`, `${title}\n`)

/** A git stand-in: answers `git tag` with tags and `git log` with log, and records the calls. */
function fakeGit(tags, log) {
  const calls = []
  const git = (...args) => {
    calls.push(args)
    return args[0] === 'tag' ? tags : log
  }
  return { git, calls }
}

describe('release notes', () => {
  it('opens with Added and Fixed in plain words, then the pull requests, then how to install', () => {
    const log =
      record('r', 'a', 'chore: release v0.4.11') +
      pr('a', 'b', 57, 'fix/path-row-names', 'fix: folder names are no longer cut off in the path row') +
      record('side57', 'b', 'fix(tree): show folder names in full') +
      pr('b', 'c', 56, 'feat/preview-find', 'feat: Cmd+F finds inside the file in the preview') +
      pr('c', 'd', 52, 'feat/line-marker', 'feat(preview): mark the clicked line (replaces #50)') +
      pr('d', 'old', 47, 'ci/script-tests', 'ci: run the release script tests in PR checks')
    const { git, calls } = fakeGit('v0.4.9\nv0.4.10\nv0.4.11\n', log)

    expect(notesFor('v0.4.11', git)).toBe(`## Added

- Cmd+F finds inside the file in the preview
- Mark the clicked line

## Fixed

- Folder names are no longer cut off in the path row

## Pull requests

- #57 fix: folder names are no longer cut off in the path row
- #56 feat: Cmd+F finds inside the file in the preview
- #52 feat(preview): mark the clicked line (replaces #50)
- #47 ci: run the release script tests in PR checks

${INSTALL}
`)
    expect(calls[1].at(-1)).toBe('v0.4.10..v0.4.11')
  })

  it('keeps pull requests that were joined to main while the last release ran', () => {
    const log =
      pr('a', 'join', 61, 'feat/b', 'feat: after the join') +
      record('join', 'prev later', 'chore: join release v1.0.0 with main') +
      pr('later', 'old', 60, 'feat/a', 'feat: during the release')
    const notes = notesFor('v1.0.1', fakeGit('v1.0.0\nv1.0.1\n', log).git)
    expect(notes).toContain('- After the join\n- During the release\n')
  })

  it('reads squash merges, direct commits and untyped titles on a typed branch', () => {
    const log =
      record('a', 'b', 'fix: squashed (#8)', 'details') +
      record('b', 'c', 'feat!: direct') +
      pr('c', 'old', 7, 'feat/x', 'margin_pane_read reads a pane')
    const notes = notesFor('v1.0.1', fakeGit('v1.0.0\n', log).git)
    expect(notes).toContain('## Added\n\n- Direct\n- margin_pane_read reads a pane\n\n## Fixed\n\n- Squashed\n')
    expect(notes).toContain('- #8 fix: squashed\n- #7 margin_pane_read reads a pane\n')
  })

  it('leaves out an empty list, and says so when both are empty', () => {
    expect(releaseNotes([{ number: 1, type: 'fix', title: 'fix: x' }])).not.toContain('## Added')
    expect(releaseNotes([])).toBe(`No added features or fixes in this release.\n\n${INSTALL}\n`)
  })

  it('does not list a change that was reverted in the same release', () => {
    const notes = releaseNotes([
      { number: 2, type: undefined, title: 'Revert "feat: x"' },
      { number: 1, type: 'feat', title: 'feat: x' },
    ])
    expect(notes).not.toContain('## Added')
    expect(notes).toContain('- #2 Revert "feat: x"\n- #1 feat: x\n')
  })

  it('does not mention people or pass HTML through from a title', () => {
    const notes = releaseNotes([{ number: 1, type: 'fix', title: 'fix: thank @someone <img>' }])
    expect(notes).not.toContain('@someone')
    expect(notes).not.toMatch(/(^|[^\\])<img>/)
  })

  it('takes the highest lower version as the last release', () => {
    expect(previousTag('v0.4.9\nv0.4.10\nv0.5.0\nv0.4.11\nvnext\n', 'v0.4.11')).toBe('v0.4.10')
    expect(previousTag('v0.1.0\n', 'v0.1.0')).toBeUndefined()
    const { git, calls } = fakeGit('v0.1.0\n', '')
    notesFor('v0.1.0', git)
    expect(calls[1].at(-1)).toBe('v0.1.0')
  })
})

describe('release.yml', () => {
  const [build, release] = readFileSync('.github/workflows/release.yml', 'utf8').split('\n  release:\n')

  it('builds the notes in the read-only job and hands them to the draft as a file', () => {
    expect(build).toContain('node scripts/release-notes.mjs "$TAG" > "${RUNNER_TEMP}/release-notes.md"')
    expect(build).toContain('path: ${{ runner.temp }}/release-notes.md')
    expect(release).toContain('--notes-file notes/release-notes.md')
    expect(release).not.toContain('scripts/')
  })
})
