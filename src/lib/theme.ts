import { useSyncExternalStore } from 'react'
import hljsDark from 'highlight.js/styles/github-dark.css?inline'
import hljsLight from 'highlight.js/styles/github.css?inline'

import { nextSetting, resolveTheme, type Theme, type ThemeSetting } from './themeModel'

export { nextSetting }
export type { Theme, ThemeSetting }

const KEY = 'margin.theme.v1'
const media = window.matchMedia('(prefers-color-scheme: light)')

function load(): ThemeSetting {
  const v = localStorage.getItem(KEY)
  return v === 'dark' || v === 'light' ? v : 'system'
}

let setting = load()
const listeners = new Set<() => void>()
const hljsStyle = document.head.appendChild(document.createElement('style'))

function apply() {
  const theme = resolveTheme(setting, media.matches)
  document.documentElement.dataset.theme = theme
  hljsStyle.textContent = theme === 'light' ? hljsLight : hljsDark
  listeners.forEach((l) => l())
}

export function setThemeSetting(next: ThemeSetting) {
  setting = next
  localStorage.setItem(KEY, next)
  apply()
}

media.addEventListener('change', apply)
apply()

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const useThemeSetting = () => useSyncExternalStore(subscribe, () => setting)
export const useTheme = (): Theme => {
  useThemeSetting()
  return resolveTheme(setting, media.matches)
}
