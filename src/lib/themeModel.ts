export type ThemeSetting = 'dark' | 'light' | 'system'
export type Theme = 'dark' | 'light'

const ORDER: ThemeSetting[] = ['system', 'light', 'dark']

export function resolveTheme(setting: ThemeSetting, systemIsLight: boolean): Theme {
  return setting === 'system' ? (systemIsLight ? 'light' : 'dark') : setting
}

export const nextSetting = (s: ThemeSetting): ThemeSetting => ORDER[(ORDER.indexOf(s) + 1) % ORDER.length]
