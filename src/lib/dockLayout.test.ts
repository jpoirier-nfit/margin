import { describe, expect, it } from 'vitest'
import { balancePlan, balanceSizes, clampBox, leftEdgeGroup, minimumsFor, nextTreeWidth, savedTreeWidth, snapBox } from './dockLayout'

describe('minimumsFor', () => {
  it('gives each pane its own minimum and extra files panes the files minimum', () => {
    expect(minimumsFor('tree').minimumWidth).toBe(180)
    expect(minimumsFor('tree:3').minimumWidth).toBe(180)
    expect(minimumsFor('viewer').minimumWidth).toBe(320)
    expect(minimumsFor('git').minimumWidth).toBe(260)
  })

  it('has a fallback for an unknown pane', () => {
    expect(minimumsFor('whatever').minimumWidth).toBeGreaterThan(0)
  })
})

describe('clampBox', () => {
  const win = { width: 1000, height: 600 }

  it('leaves a box that fits alone', () => {
    expect(clampBox({ left: 10, top: 20, width: 300, height: 200 }, win)).toEqual({ left: 10, top: 20, width: 300, height: 200 })
  })

  it('pulls a box that is off the right and bottom back inside after the window shrinks', () => {
    expect(clampBox({ left: 900, top: 550, width: 300, height: 200 }, win)).toEqual({ left: 700, top: 400, width: 300, height: 200 })
  })

  it('pulls a box off the left and top back to the origin', () => {
    expect(clampBox({ left: -50, top: -5, width: 300, height: 200 }, win)).toEqual({ left: 0, top: 0, width: 300, height: 200 })
  })

  it('shrinks a box larger than the window', () => {
    expect(clampBox({ left: 40, top: 40, width: 2000, height: 900 }, win)).toEqual({ left: 0, top: 0, width: 1000, height: 600 })
  })
})

describe('snapBox', () => {
  const win = { width: 1000, height: 600 }
  const box = { left: 0, top: 0, width: 300, height: 200 }

  it('snaps to the window edges within 12 px', () => {
    expect(snapBox({ ...box, left: 9, top: 8 }, win, [])).toEqual({ left: 0, top: 0 })
    expect(snapBox({ ...box, left: 691, top: 395 }, win, [])).toEqual({ left: 700, top: 400 })
  })

  it('does not snap beyond the distance', () => {
    expect(snapBox({ ...box, left: 13, top: 13 }, win, [])).toEqual({ left: 13, top: 13 })
  })

  it('snaps to another pane edge, either side of it', () => {
    const other = { left: 500, top: 100, width: 200, height: 300 }
    expect(snapBox({ ...box, left: 205, top: 250 }, win, [other])).toEqual({ left: 200, top: 250 })
    expect(snapBox({ ...box, left: 709, top: 250 }, win, [other])).toEqual({ left: 700, top: 250 })
    expect(snapBox({ ...box, left: 300, top: 395 }, win, [other])).toEqual({ left: 300, top: 400 })
  })

  it('takes the nearest edge when several are in range', () => {
    const others = [{ left: 100, top: 0, width: 10, height: 10 }, { left: 106, top: 0, width: 10, height: 10 }]
    expect(snapBox({ ...box, left: 104, top: 300 }, win, others).left).toBe(106)
  })

  it('snaps each axis independently', () => {
    expect(snapBox({ ...box, left: 5, top: 300 }, win, [])).toEqual({ left: 0, top: 300 })
  })
})

describe('balanceSizes', () => {
  it('splits evenly', () => {
    expect(balanceSizes(900, [100, 100, 100])).toEqual([300, 300, 300])
  })

  it('lets a minimum win and shares the rest', () => {
    expect(balanceSizes(900, [100, 500, 100])).toEqual([200, 500, 200])
  })

  it('returns the minimums when the window is smaller than their sum', () => {
    expect(balanceSizes(300, [180, 320, 260])).toEqual([180, 320, 260])
  })

  it('gives one pane everything', () => {
    expect(balanceSizes(777, [180])).toEqual([777])
  })

  it('keeps the total when sizes do not divide evenly', () => {
    const sizes = balanceSizes(1000, [100, 100, 100])
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(1000)
  })

  it('handles no parts', () => {
    expect(balanceSizes(500, [])).toEqual([])
  })
})

const leaf = (id: string, size: number) => ({ type: 'leaf', data: { id, views: [id] }, size })
const branch = (size: number, ...children: unknown[]) => ({ type: 'branch', data: children, size })
const minimumOf = (_: string, axis: 'width' | 'height') => (axis === 'width' ? 200 : 100)

describe('balancePlan', () => {
  it('evens out a row of three panes, leaving the last to take the remainder', () => {
    const layout = { grid: { orientation: 'HORIZONTAL', root: branch(900, leaf('a', 100), leaf('b', 600), leaf('c', 200)) } }
    expect(balancePlan(layout, minimumOf)).toEqual([
      { groupId: 'a', axis: 'width', size: 300 },
      { groupId: 'b', axis: 'width', size: 300 },
    ])
  })

  it('balances a column nested in a row along its own axis', () => {
    const layout = {
      grid: { orientation: 'HORIZONTAL', root: branch(1000, leaf('a', 700), branch(300, leaf('b', 450), leaf('c', 150))) },
    }
    expect(balancePlan(layout, minimumOf)).toEqual([
      { groupId: 'a', axis: 'width', size: 500 },
      { groupId: 'b', axis: 'height', size: 300 },
    ])
  })

  it('gives a nested row of two panes its combined minimum before sharing', () => {
    const layout = {
      grid: { orientation: 'HORIZONTAL', root: branch(600, leaf('a', 300), branch(300, branch(100, leaf('b', 150), leaf('c', 150)))) },
    }
    const [first] = balancePlan(layout, minimumOf)
    expect(first.size).toBe(200)
  })

  it('has nothing to do for a single pane or an empty layout', () => {
    expect(balancePlan({ grid: { orientation: 'HORIZONTAL', root: branch(900, leaf('a', 900)) } }, minimumOf)).toEqual([])
    expect(balancePlan({}, minimumOf)).toEqual([])
  })

  it('pins every pane at its minimum when the window is too small', () => {
    const layout = { grid: { orientation: 'HORIZONTAL', root: branch(300, leaf('a', 100), leaf('b', 100), leaf('c', 100)) } }
    expect(balancePlan(layout, minimumOf).map((r) => r.size)).toEqual([200, 200])
  })
})

describe('leftEdgeGroup', () => {
  const leaf = (views: string[], id: string) => ({ type: 'leaf', data: { views, id }, size: 100 })
  const layout = (data: unknown[], orientation = 'HORIZONTAL') => ({ grid: { root: { type: 'branch', data }, orientation } })

  it('finds the group at the left edge that shows the pane', () => {
    expect(leftEdgeGroup(layout([leaf(['tree', 'tree:2'], '1'), leaf(['viewer'], '2')]), 'tree')).toBe('1')
  })

  it('is null when the pane was moved off the left edge', () => {
    expect(leftEdgeGroup(layout([leaf(['viewer'], '2'), leaf(['tree'], '1')]), 'tree')).toBeNull()
  })

  it('is null when the left edge is split into rows, the layout is rows, or the pane is alone', () => {
    expect(leftEdgeGroup(layout([{ type: 'branch', data: [leaf(['tree'], '1'), leaf(['git'], '3')] }, leaf(['viewer'], '2')]), 'tree')).toBeNull()
    expect(leftEdgeGroup(layout([leaf(['tree'], '1'), leaf(['viewer'], '2')], 'VERTICAL'), 'tree')).toBeNull()
    expect(leftEdgeGroup(layout([leaf(['tree'], '1')]), 'tree')).toBeNull()
    expect(leftEdgeGroup(null, 'tree')).toBeNull()
  })
})

describe('savedTreeWidth', () => {
  it('reads a saved width, never below the minimum', () => {
    expect(savedTreeWidth('300', 180)).toBe(300)
    expect(savedTreeWidth('312.5', 180)).toBe(312.5)
    expect(savedTreeWidth('40', 180)).toBe(180)
  })

  it('is null for a missing, empty, non-numeric, zero, negative or infinite value', () => {
    for (const raw of [null, '', '  ', 'wide', '0', '-40', 'Infinity', 'NaN', '300px']) expect(savedTreeWidth(raw, 180)).toBeNull()
  })
})

describe('nextTreeWidth', () => {
  const pinned = (n: number) => ({ pinned: n, settled: null })

  it('takes the first width it sees as the pin', () => {
    expect(nextTreeWidth({ pinned: null, settled: null }, 280, false)).toEqual({ state: pinned(280) })
  })

  it('takes a width the owner set on purpose', () => {
    expect(nextTreeWidth(pinned(280), 340, true)).toEqual({ state: pinned(340) })
  })

  it('puts any other change back to the pin', () => {
    expect(nextTreeWidth(pinned(280), 190, false)).toEqual({ state: pinned(280), resizeTo: 280 })
    expect(nextTreeWidth(pinned(280), 410, false)).toEqual({ state: pinned(280), resizeTo: 280 })
  })

  it('does nothing at the pin, within half a pixel', () => {
    expect(nextTreeWidth(pinned(280), 280.4, false)).toEqual({ state: pinned(280) })
  })

  it('does not retry a resize the minimums would not let fit until the width moves again', () => {
    const squeezed = { pinned: 280, settled: 220 }
    expect(nextTreeWidth(squeezed, 220, false)).toEqual({ state: squeezed })
    expect(nextTreeWidth(squeezed, 200, false)).toEqual({ state: squeezed, resizeTo: 280 })
  })

  it('leaves the pin alone while the pane is not at the left edge', () => {
    expect(nextTreeWidth(pinned(280), null, true)).toEqual({ state: pinned(280) })
  })
})
