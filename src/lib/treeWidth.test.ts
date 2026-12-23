import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ api: {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

let d: typeof import('./dock')

/**
 * Just enough of dockview for the pin: three columns (files, preview, recent) whose widths share a 1200 px window.
 * `setSize` on the files group takes the difference from the rightmost column first, as dockview's splitview does.
 */
function fakeDock(treeWidth = 280) {
  let listener: (() => void) | null = null
  const widths = { '1': treeWidth, '2': 1200 - treeWidth - 460, '3': 460 }
  let columns: { id: '1' | '2' | '3'; views: string[] }[] = [
    { id: '1', views: ['tree'] },
    { id: '2', views: ['viewer'] },
    { id: '3', views: ['recent'] },
  ]
  const setSize = vi.fn((id: '1' | '2' | '3', width: number) => {
    const ix = columns.findIndex((c) => c.id === id)
    let delta = width - widths[id]
    widths[id] = width
    for (const c of [...columns.slice(ix + 1)].reverse()) {
      const take = Math.min(delta, widths[c.id] - 100)
      widths[c.id] -= take
      delta -= take
    }
  })
  const group = (id: '1' | '2' | '3') => ({
    get width() {
      return widths[id]
    },
    api: { setSize: ({ width }: { width: number }) => setSize(id, width) },
  })
  const dock = {
    toJSON: () => ({
      grid: { orientation: 'HORIZONTAL', root: { type: 'branch', data: columns.map((c) => ({ type: 'leaf', data: { id: c.id, views: c.views }, size: widths[c.id] })) } },
    }),
    getGroup: (id: string) => (id in widths ? group(id as '1' | '2' | '3') : undefined),
    onDidLayoutChange: (l: () => void) => {
      listener = l
      return { dispose: () => (listener = null) }
    },
  }
  return {
    dock: dock as unknown as import('./dock').TreePinDock,
    widths,
    setSize,
    /** Dockview changing the widths on its own (a pane opening, closing, or a proportional relayout), then the event. */
    change: (w: Partial<typeof widths>, fire = true) => {
      Object.assign(widths, w)
      if (fire) listener?.()
    },
    moveTreeRight: () => {
      columns = [columns[1], columns[2], columns[0]]
    },
    /** The files pane closes: the preview takes its width. */
    closeTree: () => {
      widths['2'] += widths['1']
      columns = columns.filter((c) => c.id !== '1')
      listener?.()
    },
    /** The files pane comes back at the left edge at `width` (its PANE_WIDTHS width), taken from the preview. */
    reopenTree: (width: number) => {
      widths['2'] -= width
      widths['1'] = width
      columns = [{ id: '1', views: ['tree'] }, ...columns]
      listener?.()
    },
    subscribed: () => listener !== null,
  }
}

beforeEach(async () => {
  vi.resetModules()
  d = await import('./dock')
})

describe('pinTreeWidth', () => {
  it('puts the files pane back to its width when another pane opens, taking the space from the right', () => {
    const f = fakeDock()
    d.pinTreeWidth(f.dock)
    f.change({ '1': 200, '2': 400, '3': 600 }) // a pane added at the right redistributed the columns
    expect(f.setSize).toHaveBeenCalledWith('1', 280)
    expect(f.widths).toEqual({ '1': 280, '2': 400, '3': 520 })
  })

  it('does not resize when nothing moved the files pane', () => {
    const f = fakeDock()
    d.pinTreeWidth(f.dock)
    f.change({ '2': 500, '3': 420 })
    expect(f.setSize).not.toHaveBeenCalled()
  })

  it('keeps the width after a window resize scaled every column', () => {
    const f = fakeDock()
    const pin = d.pinTreeWidth(f.dock)
    f.change({ '1': 350, '2': 575, '3': 575 }, false) // a proportional relayout fires no layout event
    pin.refit()
    expect(f.widths['1']).toBe(280)
  })

  it('takes a dragged width as the new pin', () => {
    const f = fakeDock()
    const pin = d.pinTreeWidth(f.dock)
    pin.dragStart()
    f.change({ '1': 340, '2': 400 })
    pin.dragEnd()
    expect(f.setSize).not.toHaveBeenCalled()
    f.change({ '1': 250, '2': 490 })
    expect(f.setSize).toHaveBeenLastCalledWith('1', 340)
  })

  it('takes the width after Balance or Reset layout as the new pin', () => {
    const f = fakeDock()
    d.pinTreeWidth(f.dock)
    d.deliberately(() => f.change({ '1': 400, '2': 400, '3': 400 }, false))
    f.change({})
    expect(f.setSize).not.toHaveBeenCalled()
    f.change({ '1': 300, '2': 500 })
    expect(f.setSize).toHaveBeenLastCalledWith('1', 400)
  })

  it('leaves a files pane that was moved off the left edge alone', () => {
    const f = fakeDock()
    d.pinTreeWidth(f.dock)
    f.moveTreeRight()
    f.change({ '1': 200 })
    expect(f.setSize).not.toHaveBeenCalled()
  })

  it('does not loop on a resize the minimums would not let fit', () => {
    const f = fakeDock()
    d.pinTreeWidth(f.dock)
    f.setSize.mockImplementation(() => {}) // dockview clamps: the width stays where it is
    f.change({ '1': 200 })
    f.change({})
    f.change({})
    expect(f.setSize).toHaveBeenCalledTimes(1)
  })

  it('puts the pinned width back when the files pane is closed and opened again', () => {
    const f = fakeDock()
    const pin = d.pinTreeWidth(f.dock)
    pin.dragStart()
    f.change({ '1': 340, '2': 400 })
    pin.dragEnd()
    f.closeTree()
    expect(f.setSize).not.toHaveBeenCalled()
    f.reopenTree(280)
    expect(f.setSize).toHaveBeenLastCalledWith('1', 340)
    expect(f.widths['1']).toBe(340)
  })

  it('stops listening once disposed, and deliberately() still runs its change', () => {
    const f = fakeDock()
    const pin = d.pinTreeWidth(f.dock)
    pin.dispose()
    expect(f.subscribed()).toBe(false)
    const change = vi.fn()
    d.deliberately(change)
    expect(change).toHaveBeenCalledOnce()
  })
})

describe('pinTreeWidth across a restart', () => {
  const store = (saved: string | null) => ({ read: vi.fn(() => saved), write: vi.fn() })

  it('uses the saved width as the first pin: a saved 300 and a restored 350 resize the tree to 300', () => {
    const f = fakeDock(350)
    d.pinTreeWidth(f.dock, store('300'))
    expect(f.setSize).toHaveBeenCalledWith('1', 300)
    expect(f.widths['1']).toBe(300)
  })

  it.each([['missing', null], ['empty', ''], ['not a number', 'wide'], ['zero', '0'], ['negative', '-40'], ['infinite', 'Infinity'], ['NaN', 'NaN']])(
    'falls back to the restored width when the saved value is %s',
    (_name, saved) => {
      const f = fakeDock(350)
      d.pinTreeWidth(f.dock, store(saved))
      expect(f.setSize).not.toHaveBeenCalled()
      f.change({ '1': 290, '2': 450 })
      expect(f.setSize).toHaveBeenLastCalledWith('1', 350)
    },
  )

  it('never pins below the files pane minimum', () => {
    const f = fakeDock(350)
    d.pinTreeWidth(f.dock, store('40'))
    expect(f.setSize).toHaveBeenCalledWith('1', 180)
  })

  it('saves the width after a drag, Balance or Reset, and not after any other change', () => {
    const f = fakeDock()
    const s = store(null)
    const pin = d.pinTreeWidth(f.dock, s)
    f.change({ '1': 200, '2': 540 })
    expect(s.write).not.toHaveBeenCalled()
    pin.dragStart()
    f.change({ '1': 340, '2': 400, '3': 460 })
    pin.dragEnd()
    expect(s.write).toHaveBeenLastCalledWith('340')
    d.deliberately(() => f.change({ '1': 400, '2': 400, '3': 400 }, false))
    expect(s.write).toHaveBeenLastCalledWith('400')
    expect(s.write).toHaveBeenCalledTimes(2)
  })
})

/** An event target that records its listeners, for the parts of the DOM bindTreePin uses. */
function fakeTarget() {
  const listeners = new Map<string, { fn: (e: Event) => void; capture: boolean }[]>()
  const capture = (o?: boolean | AddEventListenerOptions) => (typeof o === 'boolean' ? o : !!o?.capture)
  return {
    addEventListener: (type: string, fn: (e: Event) => void, o?: boolean | AddEventListenerOptions) => {
      listeners.set(type, [...(listeners.get(type) ?? []), { fn, capture: capture(o) }])
    },
    removeEventListener: (type: string, fn: (e: Event) => void, o?: boolean | EventListenerOptions) => {
      listeners.set(type, (listeners.get(type) ?? []).filter((l) => l.fn !== fn || l.capture !== capture(o)))
    },
    fire: (type: string, target: unknown = null) => (listeners.get(type) ?? []).forEach((l) => l.fn({ type, target } as unknown as Event)),
    listening: (type: string) => listeners.get(type) ?? [],
  }
}

describe('bindTreePin', () => {
  /** A dock element with a sash child and a pane child: `closest` walks up from the child as the DOM would. */
  function setup() {
    const win = fakeTarget()
    const doc = { ...fakeTarget(), defaultView: win }
    const el = { ...fakeTarget(), ownerDocument: doc }
    const sash = { closest: (s: string) => (s === '.dv-sash' ? sash : null) }
    const pane = { closest: () => null }
    const pin = { refit: vi.fn(), dragStart: vi.fn(), dragEnd: vi.fn(), deliberately: vi.fn(), dispose: vi.fn() }
    const unbind = d.bindTreePin(el as unknown as import('./dock').TreePinElement, pin)
    return { win, doc, el, sash, pane, pin, unbind }
  }

  it('listens for the press in the capture phase', () => {
    const t = setup()
    expect(t.el.listening('pointerdown').map((l) => l.capture)).toEqual([true])
  })

  it('starts a drag on a press on a sash and ends it on the release', () => {
    const t = setup()
    t.el.fire('pointerdown', t.sash)
    expect(t.pin.dragStart).toHaveBeenCalledOnce()
    expect(t.pin.dragEnd).not.toHaveBeenCalled()
    t.doc.fire('pointerup')
    expect(t.pin.dragEnd).toHaveBeenCalledOnce()
    expect(t.pin.dragStart.mock.invocationCallOrder[0]).toBeLessThan(t.pin.dragEnd.mock.invocationCallOrder[0])
  })

  it('ends the drag when the window loses focus and no release comes', () => {
    const t = setup()
    t.el.fire('pointerdown', t.sash)
    t.win.fire('blur')
    expect(t.pin.dragEnd).toHaveBeenCalledOnce()
    t.doc.fire('pointerup')
    expect(t.pin.dragEnd).toHaveBeenCalledOnce()
  })

  it('ends the drag on a cancel or lost pointer capture', () => {
    for (const type of ['pointercancel', 'lostpointercapture']) {
      const t = setup()
      t.el.fire('pointerdown', t.sash)
      t.doc.fire(type)
      expect(t.pin.dragEnd).toHaveBeenCalledOnce()
    }
  })

  it('does nothing for a press outside a sash, or a release with no drag', () => {
    const t = setup()
    t.el.fire('pointerdown', t.pane)
    t.el.fire('pointerdown', null)
    t.doc.fire('pointerup')
    t.win.fire('blur')
    expect(t.pin.dragStart).not.toHaveBeenCalled()
    expect(t.pin.dragEnd).not.toHaveBeenCalled()
  })

  it('removes every listener it added when unbound', () => {
    const t = setup()
    t.unbind()
    expect(t.el.listening('pointerdown')).toEqual([])
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) expect(t.doc.listening(type)).toEqual([])
    expect(t.win.listening('blur')).toEqual([])
  })
})
