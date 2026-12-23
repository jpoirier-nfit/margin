import { describe, expect, it } from 'vitest'
import { bridgeMovedNotice } from './bridgeNotice'

describe('bridgeMovedNotice', () => {
  it('names both ports and asks to connect again after a move', () => {
    const text = bridgeMovedNotice({ port: 50123, movedFrom: 47821, moves: 1 }, 0)
    expect(text).toContain('from port 47821 to port 50123')
    expect(text).toContain('Connect AI agent')
  })

  it.each([
    ['no status', null, 0],
    ['bridge not running', { port: null, movedFrom: null, moves: 0 }, 0],
    ['no move', { port: 47821, movedFrom: null, moves: 0 }, 0],
    ['move already dismissed', { port: 50123, movedFrom: 47821, moves: 1 }, 1],
  ])('shows nothing when %s', (_, status, dismissed) => {
    expect(bridgeMovedNotice(status, dismissed)).toBeNull()
  })

  it('shows a later move after an earlier one was dismissed', () => {
    expect(bridgeMovedNotice({ port: 50124, movedFrom: 50123, moves: 2 }, 1)).not.toBeNull()
  })
})
