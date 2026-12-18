import { expect, it, vi } from 'vitest'

it('loading the module inside a frame clears the page and stops the app', async () => {
  const replaceChildren = vi.fn()
  vi.stubGlobal('window', { self: {}, top: {} })
  vi.stubGlobal('document', { documentElement: { replaceChildren } })
  await expect(import('./frameGuard')).rejects.toThrow('Margin does not run inside a frame.')
  expect(replaceChildren).toHaveBeenCalledOnce()
})
