import { describe, expect, it } from 'vitest'
import { findConflicts, resolveConflicts, transferAction, type Ask, type AskResult } from './conflicts'
import type { Conflict } from './fileOps'

/** An `ask` that answers from a script and records what it was asked. */
function scripted(answers: AskResult[]) {
  const asked: [string, number][] = []
  const ask: Ask = async (source, remaining) => {
    asked.push([source, remaining])
    return answers.shift() ?? { answer: 'cancel', all: false }
  }
  return { ask, asked }
}

describe('findConflicts', () => {
  it('finds taken names, ignoring case, and never asks about an item already in the folder', () => {
    expect(findConflicts(['/r/a.md', '/r/B.md', '/r/d/c.md', '/r/e.md'], '/r/d', ['b.md', 'c.md', 'A.MD'])).toEqual([
      '/r/a.md', '/r/B.md',
    ])
  })
})

describe('resolveConflicts', () => {
  it('asks once per conflict with the number left', async () => {
    const s = scripted([{ answer: 'replace', all: false }, { answer: 'skip', all: false }])
    const answers = await resolveConflicts(['/r/a', '/r/b'], s.ask)
    expect(s.asked).toEqual([['/r/a', 1], ['/r/b', 0]])
    expect([...answers!]).toEqual([['/r/a', 'replace'], ['/r/b', 'skip']])
  })

  it('apply to all answers the rest without asking', async () => {
    const s = scripted([{ answer: 'keep_both', all: false }, { answer: 'replace', all: true }])
    const answers = await resolveConflicts(['/r/a', '/r/b', '/r/c', '/r/d'], s.ask)
    expect(s.asked).toEqual([['/r/a', 3], ['/r/b', 2]])
    expect([...answers!.values()]).toEqual(['keep_both', 'replace', 'replace', 'replace'])
  })

  it('cancel stops the whole operation', async () => {
    const s = scripted([{ answer: 'skip', all: false }, { answer: 'cancel', all: false }])
    expect(await resolveConflicts(['/r/a', '/r/b', '/r/c'], s.ask)).toBeNull()
  })

  it('no conflicts asks nothing', async () => {
    const s = scripted([])
    expect(await resolveConflicts([], s.ask)).toEqual(new Map())
    expect(s.asked).toEqual([])
  })
})

describe('transferAction', () => {
  const m = (e: [string, Conflict][]) => new Map(e)

  it('one call when every answer agrees', () => {
    expect(transferAction('move', ['/r/a', '/r/b'], '/r/d', m([]))).toEqual({
      op: 'move', sources: ['/r/a', '/r/b'], destDir: '/r/d', conflict: 'keep_both',
    })
    expect(transferAction('copy', ['/r/a'], '/r/d', m([['/r/a', 'replace']]))).toEqual({
      op: 'copy', sources: ['/r/a'], destDir: '/r/d', conflict: 'replace',
    })
  })

  it('a batch when answers differ, with skipped items left out', () => {
    expect(transferAction('move', ['/r/a', '/r/b', '/r/c'], '/r/d', m([['/r/a', 'replace'], ['/r/b', 'skip']]))).toEqual({
      op: 'batch',
      actions: [
        { op: 'move', sources: ['/r/c'], destDir: '/r/d', conflict: 'keep_both' },
        { op: 'move', sources: ['/r/a'], destDir: '/r/d', conflict: 'replace' },
      ],
    })
  })

  it('nothing to do when every item is skipped', () => {
    expect(transferAction('move', ['/r/a'], '/r/d', m([['/r/a', 'skip']]))).toBeNull()
  })
})
