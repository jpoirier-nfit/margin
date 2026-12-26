import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Stands in for React's state and effect hooks, as in ViewerPane.effects.test.tsx: an effect runs after a render whose
// dependencies changed.
const hooks = vi.hoisted(() => {
  let states: unknown[] = []
  let effects: { deps: unknown[]; cleanup?: () => void }[] = []
  let pending: (() => void)[] = []
  let slot = 0
  let effectSlot = 0
  return {
    reset() {
      for (const e of effects) e.cleanup?.()
      states = []
      effects = []
      pending = []
    },
    useState(init: unknown) {
      const i = slot++
      if (!(i in states)) states[i] = typeof init === 'function' ? (init as () => unknown)() : init
      return [states[i], (v: unknown) => void (states[i] = typeof v === 'function' ? (v as (s: unknown) => unknown)(states[i]) : v)]
    },
    useEffect(fn: () => void | (() => void), deps: unknown[]) {
      const i = effectSlot++
      const prev = effects[i]
      if (prev && deps.every((d, k) => Object.is(d, prev.deps[k]))) return
      pending.push(() => {
        prev?.cleanup?.()
        effects[i] = { deps, cleanup: fn() || undefined }
      })
    },
    render<T>(draw: () => T): T {
      slot = 0
      effectSlot = 0
      const out = draw()
      const run = pending
      pending = []
      for (const f of run) f()
      return out
    },
  }
})
vi.mock('react', () => ({ useState: hooks.useState, useEffect: hooks.useEffect }))

const disk = vi.hoisted(() => ({ files: new Map<string, { mtime: number; size: number }>() }))
vi.mock('./api', () => ({
  api: {
    stat: async (p: string) => {
      const f = disk.files.get(p)
      if (!f) throw new Error('missing')
      return f
    },
  },
}))

const { POLL_MS, useFileRev } = await import('./fileRev')
const { BATCH_CAP } = await import('./gitCache')

const NOTE = '/dev/tassadar/ledger/standup/today.md'
const full = Array.from({ length: BATCH_CAP }, (_, i) => `/dev/a/${i}`)
let tick = 0
let changed: string[] = []

const settle = () => new Promise((r) => setTimeout(r, 0))
const render = (path = NOTE) => hooks.render(() => useFileRev(path, tick, changed))
/** Draws until the effects a batch started have settled, and gives the file's number. */
async function drawn(path = NOTE) {
  render(path)
  await settle()
  render(path)
  await settle()
  return render(path)
}
function batch(paths: string[]) {
  tick++
  changed = paths
}
const write = (mtime: number, path = NOTE) => disk.files.set(path, { mtime, size: 10 })

beforeEach(() => {
  hooks.reset()
  disk.files.clear()
  tick = 0
  changed = []
  write(1)
})

describe('an open file that is rewritten on disk', () => {
  it('reloads when the batch names it', async () => {
    expect(await drawn()).toBe(0)
    write(2)
    batch([NOTE])
    expect(await drawn()).toBe(1)
  })

  it('reloads when the batch was cut at the cap and lost its path', async () => {
    await drawn()
    write(2)
    batch(full)
    expect(await drawn()).toBe(1)
    write(3)
    batch(full)
    expect(await drawn()).toBe(2)
  })

  it('reloads when a small batch follows the cut one before the check is back', async () => {
    await drawn()
    write(2)
    batch(full)
    render()
    batch(['/dev/a/other'])
    render()
    expect(await drawn()).toBe(1)
  })

  it('reloads when the batch names only a folder above it, and when the window regains focus', async () => {
    await drawn()
    write(2)
    batch(['/dev/tassadar'])
    expect(await drawn()).toBe(1)
    write(3)
    batch([])
    expect(await drawn()).toBe(2)
  })

  it('reloads when the file was missing and is back', async () => {
    disk.files.clear()
    await drawn()
    write(2)
    batch(full)
    expect(await drawn()).toBe(1)
  })
})

describe('an open file the watcher says nothing about', () => {
  const page = new EventTarget()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('document', page)
  })
  afterEach(() => {
    hooks.reset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const later = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    return render()
  }

  it('reloads within a second of a write or a replace by rename, once per change', async () => {
    render()
    expect(await later(2000)).toBe(0)
    write(2)
    expect(await later(POLL_MS)).toBe(1)
    expect(await later(2000)).toBe(1)
    // A rename puts another file at the path; between the two there may be none.
    disk.files.clear()
    expect(await later(POLL_MS)).toBe(1)
    disk.files.set(NOTE, { mtime: 1, size: 99 })
    expect(await later(POLL_MS)).toBe(2)
    expect(POLL_MS).toBeLessThan(1000)
  })

  it('is checked at once when the window shows again', async () => {
    render()
    await later(0)
    write(2)
    page.dispatchEvent(new Event('visibilitychange'))
    expect(await later(0)).toBe(1)
  })

  it('is no longer checked once closed', async () => {
    render()
    await later(0)
    hooks.reset()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('an open file that did not change', () => {
  it('stays as it is on a cut batch, on focus and on a batch of other files', async () => {
    await drawn()
    for (const paths of [full, [], ['/dev/a/other']]) {
      batch(paths)
      expect(await drawn()).toBe(0)
    }
  })

  it('is not reloaded for a check of the file shown before it', async () => {
    await drawn()
    write(2)
    write(1, '/dev/b.md')
    batch(full)
    render()
    render('/dev/b.md')
    expect(await drawn('/dev/b.md')).toBe(0)
  })
})
