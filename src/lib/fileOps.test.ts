import { describe, expect, it } from 'vitest'
import {
  changedSince,
  type FileAction,
  inverse,
  madeByAction,
  notesTouched,
  type ItemRecord,
  type OpRecord,
  paste,
  rangeSelected,
  runBatch,
  toggleSelected,
  UndoStack,
} from './fileOps'

const it_ = (from: string | null, to: string | null, extra: Partial<ItemRecord> = {}): ItemRecord => ({
  from,
  to,
  outcome: 'done',
  replaced: null,
  ...extra,
})

const rec = (kind: OpRecord['kind'], items: ItemRecord[]): OpRecord => ({ kind, items })

describe('inverse', () => {
  it('moves moved items back in reverse order and then restores what they replaced', () => {
    const r = rec('move', [
      it_('/r/a', '/r/d/a'),
      it_('/r/b', '/r/d/b', { outcome: 'replaced', replaced: { original: '/r/d/b', trashed: '/T/b' } }),
      it_('/r/c', null, { outcome: 'skipped' }),
    ])
    expect(inverse(r)).toEqual([
      { op: 'moveExact', from: '/r/d/b', to: '/r/b' },
      { op: 'restore', trashed: '/T/b', original: '/r/d/b' },
      { op: 'moveExact', from: '/r/d/a', to: '/r/a' },
    ])
  })

  it('renames back', () => {
    expect(inverse(rec('rename', [it_('/r/a.txt', '/r/b.txt')]))).toEqual([
      { op: 'moveExact', from: '/r/b.txt', to: '/r/a.txt' },
    ])
  })

  it('trashes copies, created items and a restored item', () => {
    const copy = rec('copy', [
      it_('/r/a', '/r/d/a 2', { outcome: 'kept_both' }),
      it_('/r/b', '/r/d/b', { outcome: 'replaced', replaced: { original: '/r/d/b', trashed: '/T/b' } }),
    ])
    expect(inverse(copy)).toEqual([
      { op: 'trashForUndo', paths: ['/r/d/b', '/r/d/a 2'] },
      { op: 'restore', trashed: '/T/b', original: '/r/d/b' },
    ])
    expect(inverse(rec('create_folder', [it_(null, '/r/new')]))).toEqual([{ op: 'trashForUndo', paths: ['/r/new'] }])
    expect(inverse(rec('create_file', [it_(null, '/r/n.md')]))).toEqual([{ op: 'trashForUndo', paths: ['/r/n.md'] }])
    expect(inverse(rec('restore', [it_('/T/a', '/r/a')]))).toEqual([{ op: 'trashForUndo', paths: ['/r/a'] }])
  })

  it('restores trashed items from where the Trash put them', () => {
    expect(inverse(rec('trash', [it_('/r/a', '/T/a'), it_('/r/b', '/T/b 2')]))).toEqual([
      { op: 'restore', trashed: '/T/b 2', original: '/r/b' },
      { op: 'restore', trashed: '/T/a', original: '/r/a' },
    ])
  })

  it('undoes every kind with master-only steps, never a feature-gated one', () => {
    const replaced = { original: '/r/d/x', trashed: '/T/x' }
    const kinds: OpRecord['kind'][] = ['move', 'copy', 'rename', 'create_folder', 'create_file', 'trash', 'restore']
    const masterOnly = new Set<FileAction['op']>(['moveExact', 'restore', 'trashForUndo'])
    for (const kind of kinds) {
      const steps = inverse(rec(kind, [it_('/r/x', '/r/d/x', { outcome: 'replaced', replaced })]))
      expect(steps.length, kind).toBeGreaterThan(0)
      for (const s of steps) expect(masterOnly.has(s.op), `${kind}: ${s.op}`).toBe(true)
    }
  })

  it('has nothing to undo when every item was skipped', () => {
    expect(inverse(rec('copy', [it_('/r/a', null, { outcome: 'skipped' })]))).toEqual([])
  })
})

/** A fake backend that logs every action and answers with a record naming it. */
function fakeRun() {
  const log: FileAction[] = []
  const run = async (a: FileAction): Promise<OpRecord> => {
    log.push(a)
    return rec('rename', [it_('/r/x', `/r/${log.length}`)])
  }
  return { log, run }
}

const action = (n: number): FileAction => ({ op: 'rename', path: `/r/a${n}`, newName: `b${n}` })
const recordFor = (n: number) => rec('rename', [it_(`/r/a${n}`, `/r/b${n}`)])

describe('UndoStack', () => {
  it('undoes newest first and redoes in the same order', async () => {
    const s = new UndoStack()
    const { log, run } = fakeRun()
    s.push(action(1), recordFor(1))
    s.push(action(2), recordFor(2))
    await s.undo(run)
    await s.undo(run)
    expect(log).toEqual([
      { op: 'moveExact', from: '/r/b2', to: '/r/a2' },
      { op: 'moveExact', from: '/r/b1', to: '/r/a1' },
    ])
    await s.redo(run)
    await s.redo(run)
    expect(log.slice(2)).toEqual([action(1), action(2)])
    expect(await s.redo(run)).toBe(false)
  })

  it('undoes a redone action from its new record', async () => {
    const s = new UndoStack()
    const { log, run } = fakeRun()
    s.push(action(1), recordFor(1))
    await s.undo(run)
    await s.redo(run)
    await s.undo(run)
    expect(log[2]).toEqual({ op: 'moveExact', from: '/r/2', to: '/r/x' })
  })

  it('clears redo after a new action', async () => {
    const s = new UndoStack()
    const { run } = fakeRun()
    s.push(action(1), recordFor(1))
    await s.undo(run)
    expect(s.canRedo).toBe(true)
    s.push(action(2), recordFor(2))
    expect(s.canRedo).toBe(false)
  })

  it('keeps at most the cap, dropping the oldest', async () => {
    const s = new UndoStack(3)
    const { log, run } = fakeRun()
    for (let n = 1; n <= 5; n++) s.push(action(n), recordFor(n))
    while (await s.undo(run));
    expect(log.map((a) => (a.op === 'moveExact' ? a.to : ''))).toEqual(['/r/a5', '/r/a4', '/r/a3'])
  })

  it('a failed undo puts back the steps that ran, keeps its entry and rethrows', async () => {
    const s = new UndoStack()
    const moved = rec('move', [it_('/r/a', '/r/d/a'), it_('/r/b', '/r/d/b')])
    s.push({ op: 'move', sources: ['/r/a', '/r/b'], destDir: '/r/d', conflict: 'keep_both' }, moved)
    const ran: FileAction[] = []
    const run = async (a: FileAction): Promise<OpRecord> => {
      ran.push(a)
      if (a.op === 'moveExact' && a.from === '/r/d/a') throw new Error('gone')
      return a.op === 'moveExact' ? rec('move', [it_(a.from, a.to)]) : rec('move', [])
    }
    await expect(s.undo(run)).rejects.toThrow('gone')
    expect(ran).toEqual([
      { op: 'moveExact', from: '/r/d/b', to: '/r/b' },
      { op: 'moveExact', from: '/r/d/a', to: '/r/a' },
      { op: 'moveExact', from: '/r/b', to: '/r/d/b' },
    ])
    expect(s.canUndo).toBe(true)
    expect(s.canRedo).toBe(false)
  })

  it('clear empties both directions', async () => {
    const s = new UndoStack()
    const { run } = fakeRun()
    s.push(action(1), recordFor(1))
    s.push(action(2), recordFor(2))
    await s.undo(run)
    s.clear()
    expect(s.canUndo || s.canRedo).toBe(false)
    expect(await s.undo(run)).toBe(false)
  })
})

describe('clipboard', () => {
  it('a cut pastes as a move once', () => {
    const out = paste({ mode: 'cut', paths: ['/r/a'] }, '/r/d', 'keep_both')
    expect(out).toEqual({ action: { op: 'move', sources: ['/r/a'], destDir: '/r/d', conflict: 'keep_both' }, next: null })
  })

  it('a copy pastes as a copy and stays on the clipboard', () => {
    const clip = { mode: 'copy' as const, paths: ['/r/a', '/r/b'] }
    const out = paste(clip, '/r/d', 'skip')
    expect(out?.action).toEqual({ op: 'copy', sources: ['/r/a', '/r/b'], destDir: '/r/d', conflict: 'skip' })
    expect(out?.next).toBe(clip)
  })

  it('an empty clipboard pastes nothing', () => {
    expect(paste(null, '/r', 'skip')).toBeNull()
    expect(paste({ mode: 'copy', paths: [] }, '/r', 'skip')).toBeNull()
  })
})

describe('selection', () => {
  it('toggles one path', () => {
    expect(toggleSelected(['/a'], '/b')).toEqual(['/a', '/b'])
    expect(toggleSelected(['/a', '/b'], '/a')).toEqual(['/b'])
  })

  it('selects a range in tree order in either direction', () => {
    const rows = ['/a', '/b', '/c', '/d']
    expect(rangeSelected(rows, '/b', '/d')).toEqual(['/b', '/c', '/d'])
    expect(rangeSelected(rows, '/d', '/b')).toEqual(['/b', '/c', '/d'])
    expect(rangeSelected(rows, null, '/c')).toEqual(['/c'])
    expect(rangeSelected(rows, '/gone', '/c')).toEqual(['/c'])
    expect(rangeSelected(rows, '/a', '/gone')).toEqual([])
  })
})

describe('runBatch', () => {
  const moveRec = (from: string, to: string): OpRecord => rec('move', [it_(from, to)])
  const a: FileAction = { op: 'move', sources: ['/r/a'], destDir: '/r/d', conflict: 'keep_both' }
  const b: FileAction = { op: 'move', sources: ['/r/b'], destDir: '/r/d', conflict: 'replace' }

  it('merges the records of every step into one', async () => {
    const run = async (x: FileAction) => (x === a ? moveRec('/r/a', '/r/d/a') : moveRec('/r/b', '/r/d/b'))
    expect(await runBatch(run, [a, b])).toEqual(rec('move', [it_('/r/a', '/r/d/a'), it_('/r/b', '/r/d/b')]))
  })

  it('undoes the earlier steps when a later one fails, then rethrows', async () => {
    const ran: FileAction[] = []
    const run = async (x: FileAction) => {
      ran.push(x)
      if (x === b) throw new Error('disk full')
      return moveRec('/r/a', '/r/d/a')
    }
    await expect(runBatch(run, [a, b])).rejects.toThrow('disk full')
    expect(ran).toEqual([a, b, { op: 'moveExact', from: '/r/d/a', to: '/r/a' }])
  })

  it('says so when putting an earlier step back fails too', async () => {
    const run = async (x: FileAction) => {
      if (x === b) throw new Error('disk full')
      if (x.op === 'moveExact') throw new Error('"a" already exists.')
      return moveRec('/r/a', '/r/d/a')
    }
    await expect(runBatch(run, [a, b])).rejects.toThrow('disk full Putting the earlier items back also failed: "a" already exists.')
  })
})

describe('what undo must check first', () => {
  it('lists what copies, creates and put-backs made, and nothing for a move', () => {
    expect(madeByAction(rec('copy', [it_('/r/a', '/r/d/a'), it_('/r/b', null, { outcome: 'skipped' })]))).toEqual(['/r/d/a'])
    expect(madeByAction(rec('create_file', [it_(null, '/r/n.md')]))).toEqual(['/r/n.md'])
    expect(madeByAction(rec('move', [it_('/r/a', '/r/d/a')]))).toEqual([])
  })

  it('reports the first item whose time or size moved, and not one that is gone', () => {
    const before = { '/r/a': { mtime: 10, size: 0 }, '/r/b': { mtime: 10, size: 3 } }
    expect(changedSince(before, { '/r/a': { mtime: 10, size: 0 }, '/r/b': { mtime: 10, size: 3 } })).toBeNull()
    expect(changedSince(before, { '/r/a': { mtime: 12, size: 0 }, '/r/b': null })).toBe('/r/a')
    expect(changedSince(before, { '/r/a': null, '/r/b': { mtime: 10, size: 9 } })).toBe('/r/b')
  })

  it('finds the notes an action moves, renames or trashes, inside moved folders too', () => {
    const notes = ['/r/docs/a.md', '/r/b.md', '/r/docsx.md']
    expect(notesTouched({ op: 'move', sources: ['/r/docs'], destDir: '/r/x', conflict: 'skip' }, notes)).toEqual(['/r/docs/a.md'])
    expect(notesTouched({ op: 'rename', path: '/r/b.md', newName: 'c.md' }, notes)).toEqual(['/r/b.md'])
    expect(notesTouched({ op: 'trash', paths: ['/r/b.md'] }, notes)).toEqual(['/r/b.md'])
    expect(notesTouched({ op: 'copy', sources: ['/r/b.md'], destDir: '/r/x', conflict: 'skip' }, notes)).toEqual([])
    expect(notesTouched({ op: 'batch', actions: [{ op: 'moveExact', from: '/r/docsx.md', to: '/r/y.md' }] }, notes)).toEqual(['/r/docsx.md'])
  })
})

describe('UndoStack roots', () => {
  it('runs undo and redo in the root the action ran in, and names the next entries', async () => {
    const s = new UndoStack()
    const a: FileAction = { op: 'trash', paths: ['/p/x'] }
    s.push(a, rec('trash', [it_('/p/x', '/T/x')]), '/p')
    expect(s.nextUndo?.action).toBe(a)
    const roots: string[] = []
    const run = async (_: FileAction, root: string) => {
      roots.push(root)
      return rec('trash', [it_('/p/x', '/T/x')])
    }
    await s.undo(run)
    expect(s.nextRedo?.root).toBe('/p')
    await s.redo(run)
    expect(roots).toEqual(['/p', '/p'])
  })
})
