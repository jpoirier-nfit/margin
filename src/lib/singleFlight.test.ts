import { describe, expect, it } from 'vitest'
import { singleFlight } from './singleFlight'

const gate = () => {
  let open!: () => void
  const wait = new Promise<void>((r) => (open = r))
  return { wait, open }
}

describe('singleFlight', () => {
  it('runs a burst of calls as one run plus one follow-up', async () => {
    const gates = [gate(), gate()]
    let runs = 0
    const flight = singleFlight(async () => {
      await gates[runs++].wait
    })
    const first = flight()
    flight()
    flight()
    flight()
    expect(runs).toBe(1)
    gates[0].open()
    await Promise.resolve()
    await Promise.resolve()
    expect(runs).toBe(2)
    gates[1].open()
    await first
    expect(runs).toBe(2)
  })

  it('runs again for a call made after the previous run finished', async () => {
    let runs = 0
    const flight = singleFlight(async () => void runs++)
    await flight()
    await flight()
    expect(runs).toBe(2)
  })

  it('keeps going after a failed run', async () => {
    let runs = 0
    const flight = singleFlight(async () => {
      runs++
      if (runs === 1) throw new Error('boom')
    })
    await flight()
    await flight()
    expect(runs).toBe(2)
  })
})
