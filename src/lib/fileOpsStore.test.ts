import { beforeEach, describe, expect, it, vi } from 'vitest'

/** An in-memory folder tree behind a fake `invoke`, so actions run through `api.ts`, `runFileAction`
 *  and the `UndoStack` exactly as in the app. Paths map to 'file' or 'dir'; /T is the Trash. */
const fs = vi.hoisted(() => {
  const nodes = new Map<string, 'file' | 'dir'>()
  const mtimes = new Map<string, number>()
  const calls: string[] = []
  const args: Record<string, unknown>[] = []
  let trashed = 0
  let failOn: string | null = null
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const under = (dir: string) => [...nodes.keys()].filter((p) => p === dir || p.startsWith(`${dir}/`))
  const move = (from: string, to: string) => {
    for (const p of under(from)) {
      const kind = nodes.get(p)!
      nodes.delete(p)
      nodes.set(to + p.slice(from.length), kind)
    }
  }
  const copy = (from: string, to: string) => under(from).forEach((p) => nodes.set(to + p.slice(from.length), nodes.get(p)!))
  const toTrash = (p: string) => {
    const t = `/T/${++trashed}-${name(p)}`
    move(p, t)
    return t
  }
  const free = (dir: string, n: string) => {
    for (let i = 2; ; i++) {
      const dot = n.lastIndexOf('.')
      const c = dot > 0 ? `${dir}/${n.slice(0, dot)} ${i}${n.slice(dot)}` : `${dir}/${n} ${i}`
      if (!nodes.has(c)) return c
    }
  }
  function transfer(kind: 'move' | 'copy', a: Record<string, unknown>) {
    const items = (a.sources as string[]).map((src) => {
      let to = `${a.destDir}/${name(src)}`
      let outcome = 'done'
      let replaced = null
      if (nodes.has(to)) {
        if (a.conflict === 'skip') return { from: src, to: null, outcome: 'skipped', replaced: null }
        if (a.conflict === 'keep_both') {
          to = free(String(a.destDir), name(src))
          outcome = 'kept_both'
        } else {
          replaced = { original: to, trashed: toTrash(to) }
          outcome = 'replaced'
        }
      }
      if (kind === 'move') move(src, to)
      else copy(src, to)
      return { from: src, to, outcome, replaced }
    })
    return { kind, items }
  }
  function invoke(cmd: string, a: Record<string, unknown> = {}): unknown {
    calls.push(cmd)
    args.push(a)
    if (cmd === failOn) throw new Error('"b.md" is no longer in the Trash.')
    if (cmd.startsWith('file_ops_') && !(a.flags as { master: boolean }).master) throw new Error('File operations are off in Settings.')
    switch (cmd) {
      case 'list_dir':
        return [...nodes.keys()].filter((p) => p.slice(0, p.lastIndexOf('/')) === a.path).map((p) => ({ name: name(p), path: p, is_dir: nodes.get(p) === 'dir', hidden: name(p) === '.DS_Store' }))
      case 'file_ops_move': return transfer('move', a)
      case 'file_ops_copy': return transfer('copy', a)
      case 'file_ops_trash':
      case 'file_ops_trash_for_undo':
        return { kind: 'trash', items: (a.paths as string[]).map((p) => ({ from: p, to: toTrash(p), outcome: 'done', replaced: null })) }
      case 'file_ops_restore': {
        let to = String(a.original)
        if (nodes.has(to)) {
          if (!a.conflict) throw new Error('DESTINATION_EXISTS')
          to = free(to.slice(0, to.lastIndexOf('/')), name(to))
        }
        move(String(a.trashed), to)
        return { kind: 'restore', items: [{ from: a.trashed, to, outcome: to === a.original ? 'done' : 'kept_both', replaced: null }] }
      }
      case 'file_ops_create_file': {
        const n = String(a.name)
        const anyType = (a.flags as { newFileAnyType: boolean }).newFileAnyType
        const to = `${a.parent}/${anyType || n.includes('.') ? n : `${n}.md`}`
        nodes.set(to, 'file')
        return { kind: 'create_file', items: [{ from: null, to, outcome: 'done', replaced: null }] }
      }
      case 'stat_path': {
        const p = String(a.path)
        if (!nodes.has(p)) throw new Error('missing')
        return { name: name(p), path: p, is_dir: nodes.get(p) === 'dir', size: 0, mtime: mtimes.get(p) ?? 1, git: null, hidden: false }
      }
      case 'file_ops_move_exact':
        if (nodes.has(String(a.to))) throw new Error('already exists')
        move(String(a.from), String(a.to))
        return { kind: 'move', items: [{ from: a.from, to: a.to, outcome: 'done', replaced: null }] }
      default:
        return null
    }
  }
  return {
    nodes, calls, args, invoke,
    touch: (p: string) => void mtimes.set(p, 5),
    reset(paths: Record<string, 'file' | 'dir'>) {
      nodes.clear()
      mtimes.clear()
      calls.length = 0
      args.length = 0
      trashed = 0
      failOn = null
      Object.entries(paths).forEach(([p, k]) => nodes.set(p, k))
    },
    fail(cmd: string | null) {
      failOn = cmd
    },
    list: () => [...nodes.keys()].sort(),
  }
})

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: Record<string, unknown>) => fs.invoke(cmd, args),
  convertFileSrc: (p: string) => p,
}))

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
})

type Ops = typeof import('./fileOpsStore')
let ops: Ops

beforeEach(async () => {
  storage.clear()
  fs.reset({ '/r/a.md': 'file', '/r/b.md': 'file', '/r/docs': 'dir', '/r/docs/old.md': 'file' })
  vi.resetModules()
  ops = await import('./fileOpsStore')
})

describe('undo and redo through the stack', () => {
  it('move, then undo, then redo', async () => {
    await ops.perform('/r', { op: 'move', sources: ['/r/a.md', '/r/b.md'], destDir: '/r/docs', conflict: 'keep_both' }, 'tree')
    expect(fs.list()).toEqual(['/r/docs', '/r/docs/a.md', '/r/docs/b.md', '/r/docs/old.md'])
    expect(ops.getFileOps().toast).toMatchObject({ text: 'Moved 2 items to "docs"', offer: 'undo' })
    expect(ops.getFileOps().undoLabel).toBe('Moved 2 items to "docs"')
    expect(ops.getFileOps().selections.tree.paths).toEqual(['/r/docs/a.md', '/r/docs/b.md'])

    await ops.undo()
    expect(fs.list()).toEqual(['/r/a.md', '/r/b.md', '/r/docs', '/r/docs/old.md'])
    expect(ops.getFileOps().toast).toMatchObject({ text: 'Undid: Moved 2 items to "docs"', kind: 'undone', offer: 'redo' })
    expect(ops.getFileOps().undoLabel).toBeNull()
    expect(ops.getFileOps().redoLabel).toBe('Moved 2 items to "docs"')

    await ops.redo()
    expect(fs.list()).toEqual(['/r/docs', '/r/docs/a.md', '/r/docs/b.md', '/r/docs/old.md'])
    expect(ops.getFileOps().redoLabel).toBeNull()
  })

  it('trash, then undo puts it back', async () => {
    await ops.perform('/r', { op: 'trash', paths: ['/r/docs'] }, 'tree')
    expect(fs.list()).toEqual(['/T/1-docs', '/T/1-docs/old.md', '/r/a.md', '/r/b.md'])
    expect(ops.getFileOps().toast?.text).toBe('Moved "docs" to the Trash')
    await ops.undo()
    expect(fs.list()).toEqual(['/r/a.md', '/r/b.md', '/r/docs', '/r/docs/old.md'])
    expect(fs.calls).toContain('file_ops_restore')
  })

  it('copy, then undo trashes the copy and leaves the original', async () => {
    await ops.perform('/r', { op: 'copy', sources: ['/r/a.md'], destDir: '/r/docs', conflict: 'keep_both' })
    expect(fs.nodes.has('/r/docs/a.md')).toBe(true)
    await ops.undo()
    expect(fs.nodes.has('/r/docs/a.md')).toBe(false)
    expect(fs.nodes.has('/r/a.md')).toBe(true)
    expect(fs.calls).toContain('file_ops_trash_for_undo')
  })

  it('a failed undo shows the backend text and keeps the entry to try again', async () => {
    await ops.perform('/r', { op: 'trash', paths: ['/r/b.md'] })
    fs.fail('file_ops_restore')
    await ops.undo()
    expect(ops.getFileOps().toast).toMatchObject({
      kind: 'error', text: 'Could not undo "Moved "b.md" to the Trash": "b.md" is no longer in the Trash.',
    })
    expect(ops.getFileOps().undoLabel).toBe('Moved "b.md" to the Trash')
  })

  it('undo of a put-back whose spot is taken asks, and Keep both brings it back beside the newcomer', async () => {
    await ops.perform('/r', { op: 'trash', paths: ['/r/b.md'] })
    fs.nodes.set('/r/b.md', 'file')
    const undoing = ops.undo()
    await vi.waitFor(() => expect(ops.getFileOps().conflict).toMatchObject({ source: '/r/b.md', destDir: '/r' }))
    ops.getFileOps().conflict!.answer({ answer: 'keep_both', all: false })
    await undoing
    expect(fs.list()).toEqual(['/r/a.md', '/r/b 2.md', '/r/b.md', '/r/docs', '/r/docs/old.md'])
  })

  it('a taken spot answered with Cancel says so in words and keeps the entry', async () => {
    await ops.perform('/r', { op: 'trash', paths: ['/r/b.md'] })
    fs.nodes.set('/r/b.md', 'file')
    const undoing = ops.undo()
    await vi.waitFor(() => expect(ops.getFileOps().conflict).not.toBeNull())
    ops.getFileOps().conflict!.answer({ answer: 'cancel', all: false })
    await undoing
    expect(ops.getFileOps().toast?.text).toContain('Something with that name already exists where it came from.')
    expect(ops.getFileOps().undoLabel).toBe('Moved "b.md" to the Trash')
  })

  it('undo of a create refuses once the new file was written to', async () => {
    await ops.perform('/r', { op: 'createFile', parent: '/r', name: 'n' })
    expect(fs.nodes.has('/r/n.md')).toBe(true)
    fs.touch('/r/n.md')
    await ops.undo()
    expect(ops.getFileOps().toast?.text).toContain('"n.md" changed after it was created; move it to the Trash yourself')
    expect(fs.nodes.has('/r/n.md')).toBe(true)
    expect(fs.calls).not.toContain('file_ops_trash_for_undo')
  })

  it('undo of an untouched create trashes it', async () => {
    await ops.perform('/r', { op: 'createFile', parent: '/r', name: 'n' })
    await ops.undo()
    expect(fs.nodes.has('/r/n.md')).toBe(false)
  })

  it('undo needs only the master switch', async () => {
    await ops.perform('/r', { op: 'move', sources: ['/r/a.md'], destDir: '/r/docs', conflict: 'keep_both' })
    const { setFileOps } = await import('./settingsStore')
    setFileOps({ move: false })
    await ops.undo()
    expect(fs.nodes.has('/r/a.md')).toBe(true)
  })
})

describe('guards before an operation', () => {
  it('New note makes a note even with any file type on; only New file takes any name', async () => {
    const { setFileOps } = await import('./settingsStore')
    setFileOps({ newFileAnyType: true })
    await ops.perform('/r', { op: 'createFile', parent: '/r', name: 'ideas' })
    expect(fs.nodes.has('/r/ideas.md')).toBe(true)
    await ops.perform('/r', { op: 'createFile', parent: '/r', name: 'Makefile', anyType: true })
    expect(fs.nodes.has('/r/Makefile')).toBe(true)
  })

  it('a folder selected with something inside it acts on the folder alone', async () => {
    await ops.perform('/r', { op: 'trash', paths: ['/r/docs', '/r/docs/old.md', '/r/a.md'] })
    expect(fs.args.find((x) => 'paths' in x)?.paths).toEqual(['/r/docs', '/r/a.md'])
    ops.setClipboard('copy', ['/r/docs/old.md', '/r/docs'])
    expect(ops.getFileOps().clipboard?.paths).toEqual(['/r/docs'])
  })

  it('trashing a row whose file is already gone removes the row without an error', async () => {
    const store = await import('./store')
    const changed = vi.spyOn(store, 'onFsChanged')
    fs.nodes.delete('/r/b.md')
    const record = await ops.perform('/r', { op: 'trash', paths: ['/r/b.md'] })
    expect(record.items).toEqual([])
    expect(fs.calls).not.toContain('file_ops_trash')
    expect(ops.getFileOps().toast).toBeNull()
    expect(changed).toHaveBeenCalledWith(['/r/b.md'])
    expect(ops.getFileOps().undoLabel).toBeNull()
  })

  it('a trash of a gone file and a present one trashes only the present one', async () => {
    fs.nodes.delete('/r/b.md')
    await ops.perform('/r', { op: 'trash', paths: ['/r/a.md', '/r/b.md'] })
    expect(fs.args.find((x) => 'paths' in x)?.paths).toEqual(['/r/a.md'])
    expect(fs.list()).toEqual(['/T/1-a.md', '/r/docs', '/r/docs/old.md'])
    expect(ops.getFileOps().toast).toMatchObject({ kind: 'done', text: 'Moved "a.md" to the Trash' })
  })

  it('a second operation while one runs is refused', async () => {
    const first = ops.perform('/r', { op: 'move', sources: ['/r/a.md'], destDir: '/r/docs', conflict: 'skip' })
    await expect(ops.perform('/r', { op: 'trash', paths: ['/r/b.md'] })).rejects.toThrow('still running')
    await first
    expect(fs.nodes.has('/r/b.md')).toBe(true)
  })

  it('a note with unsaved edits is saved before it moves, and a move is refused when it cannot be', async () => {
    const store = await import('./store')
    const { NoteSaver, trackSaver } = await import('./noteSaver')
    const writes: string[] = []
    let refuse = false
    const saver = new NoteSaver(async (c) => {
      if (refuse) throw new Error('disk full')
      writes.push(`${c} before ${fs.calls.filter((x) => x === 'file_ops_move').length} moves`)
      return 2
    }, () => {}, { text: 'old', mtime: 1, crlf: false })
    trackSaver('/r/a.md', saver)
    saver.edit('mine')
    store.setNoteDirty('/r/a.md', true)
    await ops.perform('/r', { op: 'move', sources: ['/r/a.md'], destDir: '/r/docs', conflict: 'skip' })
    expect(writes).toEqual(['mine before 0 moves'])

    const other = new NoteSaver(async () => {
      if (refuse) throw new Error('disk full')
      return 3
    }, () => {}, { text: 'b', mtime: 1, crlf: false })
    trackSaver('/r/b.md', other)
    other.edit('unsaved')
    store.setNoteDirty('/r/b.md', true)
    refuse = true
    await expect(ops.perform('/r', { op: 'trash', paths: ['/r/b.md'] })).rejects.toThrow('"b.md" has edits that could not be saved')
    expect(fs.nodes.has('/r/b.md')).toBe(true)
  })
})

describe('conflicts and paste', () => {
  it('asks about each taken name; Replace for all trashes the old items and Undo brings everything back', async () => {
    fs.reset({ '/r/a.md': 'file', '/r/b.md': 'file', '/r/c.md': 'file', '/r/docs': 'dir', '/r/docs/a.md': 'file', '/r/docs/b.md': 'file' })
    const running = ops.transfer('/r', 'move', ['/r/a.md', '/r/b.md', '/r/c.md'], '/r/docs', 'tree')
    await vi.waitFor(() => expect(ops.getFileOps().conflict).not.toBeNull())
    expect(ops.getFileOps().conflict).toMatchObject({ source: '/r/a.md', destDir: '/r/docs', remaining: 1 })
    ops.getFileOps().conflict!.answer({ answer: 'replace', all: true })
    await running
    expect(fs.list()).toEqual(['/T/1-a.md', '/T/2-b.md', '/r/docs', '/r/docs/a.md', '/r/docs/b.md', '/r/docs/c.md'])
    expect(ops.getFileOps().conflict).toBeNull()

    await ops.undo()
    expect(fs.list()).toEqual(['/r/a.md', '/r/b.md', '/r/c.md', '/r/docs', '/r/docs/a.md', '/r/docs/b.md'])
  })

  it('different answers run as one undoable batch; Skip leaves the item alone', async () => {
    fs.reset({ '/r/a.md': 'file', '/r/b.md': 'file', '/r/docs': 'dir', '/r/docs/a.md': 'file', '/r/docs/b.md': 'file' })
    const running = ops.transfer('/r', 'copy', ['/r/a.md', '/r/b.md'], '/r/docs', null)
    await vi.waitFor(() => expect(ops.getFileOps().conflict?.source).toBe('/r/a.md'))
    ops.getFileOps().conflict!.answer({ answer: 'keep_both', all: false })
    await vi.waitFor(() => expect(ops.getFileOps().conflict?.source).toBe('/r/b.md'))
    ops.getFileOps().conflict!.answer({ answer: 'skip', all: false })
    await running
    expect(fs.list()).toEqual(['/r/a.md', '/r/b.md', '/r/docs', '/r/docs/a 2.md', '/r/docs/a.md', '/r/docs/b.md'])
    await ops.undo()
    expect(fs.nodes.has('/r/docs/a 2.md')).toBe(false)
  })

  it('cancel in the dialog does nothing at all', async () => {
    fs.reset({ '/r/a.md': 'file', '/r/docs': 'dir', '/r/docs/a.md': 'file' })
    const running = ops.transfer('/r', 'move', ['/r/a.md'], '/r/docs', null)
    await vi.waitFor(() => expect(ops.getFileOps().conflict).not.toBeNull())
    ops.getFileOps().conflict!.answer({ answer: 'cancel', all: false })
    expect(await running).toBeNull()
    expect(fs.calls).not.toContain('file_ops_move')
  })

  it('a pasted cut is used up, a pasted copy stays on the clipboard', async () => {
    ops.setClipboard('cut', ['/r/a.md'])
    await ops.pasteInto('/r', '/r/docs', 'tree')
    expect(fs.nodes.has('/r/docs/a.md')).toBe(true)
    expect(ops.getFileOps().clipboard).toBeNull()
    ops.setClipboard('copy', ['/r/b.md'])
    await ops.pasteInto('/r', '/r/docs', 'tree')
    expect(fs.nodes.has('/r/docs/b.md')).toBe(true)
    expect(ops.getFileOps().clipboard).toEqual({ mode: 'copy', paths: ['/r/b.md'] })
  })
})

describe('what the owner made this session, which the tree keeps on screen', () => {
  it('records created, pasted and moved results, newest last, and not what went to the Trash', async () => {
    expect(ops.getFileOps().made).toEqual([])
    await ops.perform('/r', { op: 'createFile', parent: '/r', name: '.DS_Store', anyType: true })
    ops.setClipboard('copy', ['/r/b.md'])
    await ops.pasteInto('/r', '/r/docs', 'tree')
    await ops.perform('/r', { op: 'move', sources: ['/r/a.md'], destDir: '/r/docs', conflict: 'keep_both' })
    expect(ops.getFileOps().made).toEqual(['/r/.DS_Store', '/r/docs/b.md', '/r/docs/a.md'])
    await ops.perform('/r', { op: 'trash', paths: ['/r/docs/old.md'] })
    expect(ops.getFileOps().made).toEqual(['/r/.DS_Store', '/r/docs/b.md', '/r/docs/a.md'])
  })

  it('keeps one copy of a path, moved to the end, and only the newest MAX_MADE', () => {
    ops.noteMade(['/r/x', '/r/y'])
    ops.noteMade(['/r/x'])
    expect(ops.getFileOps().made).toEqual(['/r/y', '/r/x'])
    ops.noteMade(Array.from({ length: ops.MAX_MADE + 5 }, (_, i) => `/r/n${i}`))
    const made = ops.getFileOps().made
    expect(made).toHaveLength(ops.MAX_MADE)
    expect(made[0]).toBe('/r/n5')
    expect(made[made.length - 1]).toBe(`/r/n${ops.MAX_MADE + 4}`)
  })

  it('Trash after Cmd-A over the drawn rows leaves a hidden file alone', async () => {
    fs.reset({ '/r/.DS_Store': 'file', '/r/a.md': 'file' })
    const { treeRows } = await import('./treeFilter')
    const { selectAll } = await import('./treeSelection')
    const listing = [{ path: '/r/.DS_Store', hidden: true }, { path: '/r/a.md', hidden: false }]
    const sel = selectAll(treeRows(listing, { showHidden: false, keep: [], git: {}, dirtyDirs: new Set() }).map((x) => x.path))
    await ops.perform('/r', { op: 'trash', paths: sel.paths })
    expect(fs.list()).toEqual(['/T/1-a.md', '/r/.DS_Store'])
  })
})

describe('the conflict question', () => {
  it.each([
    ['.DS_Store', true],
    ['a.md', false],
  ])('says whether the existing %s is flagged hidden', async (n, hidden) => {
    fs.reset({ [`/r/${n}`]: 'file', '/r/docs': 'dir', [`/r/docs/${n}`]: 'file' })
    const running = ops.transfer('/r', 'copy', [`/r/${n}`], '/r/docs', null)
    await vi.waitFor(() => expect(ops.getFileOps().conflict).toMatchObject({ source: `/r/${n}`, existingHidden: hidden }))
    ops.getFileOps().conflict!.answer({ answer: 'cancel', all: false })
    await running
  })
})
