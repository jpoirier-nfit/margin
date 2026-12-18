import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// Every dialog here opens from a `useState(false)`: rendering them open means starting that state at true. The
// stores have no server snapshot, so a server render reads the client one.
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  const useState = ((init?: unknown) => (init === false ? [true, () => {}] : react.useState(init))) as typeof react.useState
  const useSyncExternalStore = ((sub, get, server) => react.useSyncExternalStore(sub, get, server ?? get)) as typeof react.useSyncExternalStore
  const hooks = { useState, useSyncExternalStore }
  return { ...react, ...hooks, default: { ...react, ...hooks } }
})
vi.mock('react-dom', async (orig) => ({ ...(await orig<typeof import('react-dom')>()), createPortal: (node: unknown) => node }))
vi.mock('./lib/api', () => ({ api: {} }))
vi.mock('./lib/fileOpsStore', () => ({
  useFileOps: () => ({ conflict: { source: '/r/a.md', destDir: '/r/b', remaining: 0, answer: () => {} } }),
  getFileOps: () => ({}), dismissToast: () => {}, redo: () => {}, undo: () => {}, setSelection: () => {},
}))
vi.mock('./lib/gitAuth', async (orig) => ({ ...(await orig<typeof import('./lib/gitAuth')>()), useGitAuthDialogOpen: () => true }))
vi.mock('./lib/store', async (orig) => {
  const store = await orig<typeof import('./lib/store')>()
  return { ...store, useApp: () => ({ ...store.getApp(), selected: '/r/a.md' }) }
})
vi.mock('./panes/ViewerPane', () => ({ Body: () => null }))
vi.mock('./lib/theme', () => ({ useThemeSetting: () => 'dark', nextSetting: () => 'light', setThemeSetting: () => {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
vi.stubGlobal('document', { body: {} })

const { MODAL_SELECTOR } = await import('./lib/viewMenus')
const { ConflictDialog } = await import('./FileOpsUI')
const { ReleaseConfirm } = await import('./UpdateBar')
const { GitAuthDialog } = await import('./panes/GitAuthDialog')
const { QuickLook } = await import('./QuickLook')
const { SettingsMenu } = await import('./SettingsMenu')
const { ShortcutsHelp } = await import('./ToolbarExtras')

const check = { current: '0.2.1', latest: '0.3.0', tag: 'v0.3.0', notesUrl: 'https://example.com/notes' }

/** The opening tag of the dialog's root, the element with role="dialog". */
const dialogTag = (el: ReactElement) => /<[a-z]+ [^>]*role="dialog"[^>]*>/.exec(renderToStaticMarkup(el))?.[0] ?? ''

describe('MODAL_SELECTOR', () => {
  it.each([
    ['the conflict question', <ConflictDialog />],
    ['the update dialog', <ReleaseConfirm check={check as never} onInstall={() => {}} onCancel={() => {}} />],
    ['Git sign-in', <GitAuthDialog />],
    ['quick look', <QuickLook />],
    ['Settings', <SettingsMenu onShowHidden={() => {}} />],
    ['Shortcuts', <ShortcutsHelp />],
  ])('matches the root of %s, so Cmd-T and Cmd-O wait while it is open', (_, el) => {
    const attr = /^\[([a-z-]+)="([^"]+)"\]$/.exec(MODAL_SELECTOR)
    expect(attr).not.toBeNull()
    expect(dialogTag(el)).toContain(`${attr![1]}="${attr![2]}"`)
  })
})
