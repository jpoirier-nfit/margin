import { describe, expect, it } from 'vitest'
import {
  flushNotes, fromDisk, keepDraft, NoteSaver, remapDrafts, takeDraft, toDisk, trackSaver, unsavedNotes, usesCrlf,
  type NoteStatus,
} from './noteSaver'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}

function harness(text = 'a') {
  const writes: { content: string; expected: number | null; force: boolean; done: ReturnType<typeof deferred<number>> }[] = []
  const statuses: NoteStatus[] = []
  const saver = new NoteSaver(
    (content, expected, force) => {
      const done = deferred<number>()
      writes.push({ content, expected, force, done })
      return done.promise
    },
    (s) => statuses.push(s),
    { text, mtime: 1, crlf: false },
  )
  return { saver, writes, statuses, last: () => statuses[statuses.length - 1] }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('NoteSaver', () => {
  it('keeps text typed during a save unsaved, then saves it', async () => {
    const { saver, writes, last } = harness()
    saver.edit('ab')
    const first = saver.save()
    saver.edit('abc')
    writes[0].done.resolve(2)
    await first
    expect(last()).toBe('unsaved')
    expect(saver.dirty).toBe(true)

    const second = saver.save()
    expect(writes[1].content).toBe('abc')
    expect(writes[1].expected).toBe(2)
    writes[1].done.resolve(3)
    await second
    expect(last()).toBe('saved')
    expect(saver.dirty).toBe(false)
  })

  it('does not take its own save for a change on disk, before or during the check', async () => {
    const { saver, writes } = harness()
    saver.edit('ab')
    void saver.save()
    const during = saver.changedOnDisk(async () => 2) // the disk has the new time before the save has answered
    writes[0].done.resolve(2)
    expect(await during).toBe(false)

    let asked = 0
    const across = saver.changedOnDisk(async () => {
      if (asked++ === 0) {
        saver.edit('abc')
        void saver.save()
        setTimeout(() => writes[1].done.resolve(3), 0)
        return 2
      }
      return 3
    })
    expect(await across).toBe(false)
    expect(asked).toBe(2)
  })

  it('sees a change someone else made, and keeps the unsaved text', async () => {
    const { saver, writes } = harness()
    saver.edit('mine')
    expect(await saver.changedOnDisk(async () => 5)).toBe(true)
    expect(saver.text).toBe('mine')
    expect(saver.dirty).toBe(true)
    expect(writes).toHaveLength(0)
  })

  it('never runs two writes at once', async () => {
    const { saver, writes } = harness()
    saver.edit('x')
    void saver.save()
    saver.edit('xy')
    const queued = saver.save()
    expect(writes).toHaveLength(1)
    writes[0].done.resolve(2)
    await tick()
    expect(writes).toHaveLength(2)
    expect(writes[1].content).toBe('xy')
    writes[1].done.resolve(3)
    await queued
  })

  it('does nothing when there is nothing to save', async () => {
    const { saver, writes } = harness()
    await saver.save()
    expect(writes).toHaveLength(0)
  })

  it('flush saves pending edits before the editor closes', async () => {
    const { saver, writes } = harness()
    saver.edit('typed just before closing')
    const flushed = saver.flush()
    await tick()
    expect(writes[0].content).toBe('typed just before closing')
    writes[0].done.resolve(2)
    expect(await flushed).toBe(true)
  })

  it('flush reports a conflict instead of overwriting, and the draft survives', async () => {
    const { saver, writes, last } = harness()
    saver.edit('mine')
    const flushed = saver.flush()
    await tick()
    writes[0].done.reject('CHANGED_ON_DISK')
    expect(await flushed).toBe(false)
    expect(last()).toBe('conflict')
    expect(writes).toHaveLength(1)

    keepDraft('/r/n.md', saver.draft())
    expect(takeDraft('/r/n.md')).toEqual({ text: 'mine', mtime: 1, crlf: false })
    expect(takeDraft('/r/n.md')).toBeUndefined()
  })

  it('a reopened draft starts unsaved', () => {
    const s = new NoteSaver(() => Promise.resolve(1), () => {}, { text: 't', mtime: 1, crlf: false }, true)
    expect(s.dirty).toBe(true)
  })

  it('reports a failed save as an error with its message', async () => {
    const { saver, writes, statuses } = harness()
    saver.edit('x')
    const p = saver.save()
    writes[0].done.reject('disk full')
    await p
    expect(statuses).toEqual(['unsaved', 'saving', 'error'])
    expect(saver.dirty).toBe(true)
  })
})

describe('line endings', () => {
  it.each([
    ['a\r\nb\r\n', true],
    ['a\nb\n', false],
    ['a\r\nb\n', false],
    ['', false],
  ])('usesCrlf(%j) is %s', (raw, want) => expect(usesCrlf(raw)).toBe(want))

  it('round-trips a CRLF note', () => {
    const raw = 'one\r\ntwo\r\n'
    expect(toDisk(fromDisk(raw), usesCrlf(raw))).toBe(raw)
    expect(toDisk('a\nb', false)).toBe('a\nb')
  })
})

describe('open notes', () => {
  it('flushNotes saves the open notes it is given and names the ones it could not', async () => {
    const ok = new NoteSaver(async () => 2, () => {}, { text: 'a', mtime: 1, crlf: false })
    const bad = new NoteSaver(async () => Promise.reject('CHANGED_ON_DISK'), () => {}, { text: 'b', mtime: 1, crlf: false })
    const forget = [trackSaver('/r/ok.md', ok), trackSaver('/r/bad.md', bad)]
    ok.edit('a2')
    bad.edit('b2')
    expect(unsavedNotes().sort()).toEqual(['/r/bad.md', '/r/ok.md'])
    expect(await flushNotes(['/r/ok.md', '/r/bad.md', '/r/closed.md'])).toEqual(['/r/bad.md'])
    expect(unsavedNotes()).toEqual(['/r/bad.md'])
    forget.forEach((f) => f())
    expect(unsavedNotes()).toEqual([])
  })

  it('forgetting an editor that was replaced keeps the newer one', () => {
    const one = new NoteSaver(async () => 2, () => {}, { text: 'a', mtime: 1, crlf: false })
    const two = new NoteSaver(async () => 2, () => {}, { text: 'a', mtime: 1, crlf: false }, true)
    const forgetOne = trackSaver('/r/n.md', one)
    const forgetTwo = trackSaver('/r/n.md', two)
    forgetOne()
    expect(unsavedNotes()).toEqual(['/r/n.md'])
    forgetTwo()
  })

  it('drafts of closed notes count as unsaved and follow a move', () => {
    keepDraft('/r/old/n.md', { text: 'kept', mtime: 1, crlf: false })
    expect(unsavedNotes()).toEqual(['/r/old/n.md'])
    remapDrafts((p) => p.replace('/r/old/', '/r/new/'))
    expect(takeDraft('/r/old/n.md')).toBeUndefined()
    expect(takeDraft('/r/new/n.md')?.text).toBe('kept')
  })
})
