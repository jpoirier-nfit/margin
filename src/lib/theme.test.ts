import { describe, expect, it } from 'vitest'
import { nextSetting, resolveTheme } from './themeModel'

describe('theme', () => {
  it('follows the system only when set to system', () => {
    expect(resolveTheme('system', true)).toBe('light')
    expect(resolveTheme('system', false)).toBe('dark')
    expect(resolveTheme('dark', true)).toBe('dark')
    expect(resolveTheme('light', false)).toBe('light')
  })

  it('cycles through every setting', () => {
    expect(nextSetting('system')).toBe('light')
    expect(nextSetting('light')).toBe('dark')
    expect(nextSetting('dark')).toBe('system')
  })
})
