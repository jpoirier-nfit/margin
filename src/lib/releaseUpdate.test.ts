import { describe, expect, it } from 'vitest'
import {
  IDLE,
  aiMayCheck,
  errorText,
  isBusy,
  LOCAL_CHECK_STARTED,
  modeFrom,
  releaseLabel,
  restart,
  runCheck,
  runInstall,
  runLocalCheck,
  withPhase,
  type ReleaseCheck,
  type ReleaseDeps,
  type ReleaseState,
} from './releaseUpdate'

const newer: ReleaseCheck = {
  current: '0.2.0',
  latest: '0.3.0',
  newer: true,
  tag: 'v0.3.0',
  notesUrl: 'https://github.com/jpoirier-nfit/margin/releases/tag/v0.3.0',
  restartPending: false,
}

const last = (states: ReleaseState[]) => states[states.length - 1]

function recorder() {
  const states: ReleaseState[] = []
  return { states, set: (s: ReleaseState) => void states.push(s) }
}

function deps(over: Partial<ReleaseDeps> = {}) {
  const calls: string[] = []
  const d: ReleaseDeps = {
    check: async () => newer,
    install: async (tag) => {
      calls.push(`install ${tag}`)
      return '0.3.0'
    },
    readyToQuit: async () => {
      calls.push('readyToQuit')
      return true
    },
    relaunch: async () => void calls.push('relaunch'),
    ...over,
  }
  return { d, calls }
}

describe('aiMayCheck (margin_check_for_updates)', () => {
  it('starts a check only from a resting state, never over the dialog, a running install or a pending restart', () => {
    expect(aiMayCheck(IDLE)).toBe(true)
    expect(aiMayCheck({ kind: 'upToDate', current: '0.3.0' })).toBe(true)
    expect(aiMayCheck({ kind: 'failed', message: 'x' })).toBe(true)
    expect(aiMayCheck({ kind: 'checking' })).toBe(false)
    expect(aiMayCheck({ kind: 'available', check: newer })).toBe(false)
    expect(aiMayCheck({ kind: 'working', phase: 'downloading', version: '0.3.0' })).toBe(false)
    expect(aiMayCheck({ kind: 'installed', version: '0.3.0' })).toBe(false)
  })

  it('may check again once the owner closed the dialog without installing', () => {
    expect(aiMayCheck({ kind: 'available', check: newer }, false)).toBe(true)
    expect(aiMayCheck({ kind: 'installed', version: '0.3.0' }, false)).toBe(false)
  })

  it('a check it starts ends at the Install dialog and installs nothing', async () => {
    const { d, calls } = deps()
    const r = recorder()
    await runCheck(d, r.set)
    expect(last(r.states)).toEqual({ kind: 'available', check: newer })
    expect(calls).toEqual([])
  })
})

describe('runCheck', () => {
  it('shows checking, then an update with its version', async () => {
    const r = recorder()
    await runCheck(deps().d, r.set)
    expect(r.states).toEqual([{ kind: 'checking' }, { kind: 'available', check: newer }])
    expect(releaseLabel(r.states[1])).toBe('Update available: 0.3.0')
  })
  it('says up to date when the release is not newer', async () => {
    const r = recorder()
    await runCheck(deps({ check: async () => ({ ...newer, latest: '0.2.0', newer: false }) }).d, r.set)
    expect(last(r.states)).toEqual({ kind: 'upToDate', current: '0.2.0' })
    expect(releaseLabel(last(r.states))).toBe('Up to date (0.2.0)')
  })
  it('offers a restart, not the same update again, once it is installed', async () => {
    const r = recorder()
    await runCheck(deps({ check: async () => ({ ...newer, newer: false, restartPending: true }) }).d, r.set)
    expect(last(r.states)).toEqual({ kind: 'installed', version: '0.3.0' })
  })
  it('shows a refused install plainly when a newer release appeared', async () => {
    const r = recorder()
    const msg = 'A newer release was published since you checked. Check for update again.'
    await runInstall(deps({ install: () => Promise.reject(msg) }).d, newer, r.set)
    expect(last(r.states)).toEqual({ kind: 'failed', message: msg })
  })
  it('shows the backend message plainly when the check fails', async () => {
    const r = recorder()
    await runCheck(deps({ check: () => Promise.reject('No release of Margin has been published yet.') }).d, r.set)
    expect(last(r.states)).toEqual({ kind: 'failed', message: 'No release of Margin has been published yet.' })
    expect(releaseLabel(last(r.states))).toBe('Update failed: No release of Margin has been published yet.')
  })
})

describe('update mode', () => {
  it('follows a checkout only on an explicit "local"; a failed or odd answer checks releases', () => {
    expect(modeFrom('local')).toBe('local')
    expect(modeFrom('release')).toBe('release')
    expect(modeFrom(null)).toBe('release')
    expect(modeFrom(undefined)).toBe('release')
    expect(modeFrom('Local')).toBe('release')
  })
  it('a release copy on 0.4.1 is offered 0.4.3', async () => {
    const r = recorder()
    const c = { ...newer, current: '0.4.1', latest: '0.4.3', tag: 'v0.4.3' }
    await runCheck(deps({ check: async () => c }).d, r.set)
    expect(releaseLabel(last(r.states))).toBe('Update available: 0.4.3')
  })
})

describe('runLocalCheck', () => {
  it('says the check started when the updater accepts it', async () => {
    const shown: string[] = []
    await runLocalCheck(async () => {}, (m) => void shown.push(m))
    expect(shown).toEqual([LOCAL_CHECK_STARTED])
  })
  it('shows the backend message when the updater refuses', async () => {
    const shown: string[] = []
    await runLocalCheck(() => Promise.reject('This copy of Margin was not built from a local checkout.'), (m) => void shown.push(m))
    expect(shown).toEqual(['This copy of Margin was not built from a local checkout.'])
  })
  it('never shows an empty message', async () => {
    const shown: string[] = []
    await runLocalCheck(() => Promise.reject(new Error('')), (m) => void shown.push(m))
    expect(shown).toEqual(['Check for update failed.'])
  })
})

describe('runInstall', () => {
  it('downloads, installs and restarts once notes are saved', async () => {
    const r = recorder()
    const { d, calls } = deps()
    await runInstall(d, newer, r.set)
    expect(r.states).toEqual([
      { kind: 'working', phase: 'downloading', version: '0.3.0' },
      { kind: 'installed', version: '0.3.0' },
    ])
    expect(calls).toEqual(['install v0.3.0', 'readyToQuit', 'relaunch'])
  })
  it('stays on the installed state when the owner keeps unsaved notes open', async () => {
    const r = recorder()
    const { d, calls } = deps({ readyToQuit: async () => false })
    await runInstall(d, newer, r.set)
    expect(last(r.states)).toEqual({ kind: 'installed', version: '0.3.0' })
    expect(releaseLabel(last(r.states))).toBe('Installed 0.3.0. Restart Margin to use it.')
    expect(calls).toEqual(['install v0.3.0'])
  })
  it('reports a failed install and never restarts', async () => {
    const r = recorder()
    const { d, calls } = deps({ install: () => Promise.reject(new Error('The download does not match its checksum.')) })
    await runInstall(d, newer, r.set)
    expect(last(r.states)).toEqual({ kind: 'failed', message: 'The download does not match its checksum.' })
    expect(calls).toEqual([])
  })
  it('reports a failed restart', async () => {
    const r = recorder()
    await runInstall(deps({ relaunch: () => Promise.reject('Could not restart Margin.') }).d, newer, r.set)
    expect(last(r.states)).toEqual({ kind: 'failed', message: 'Could not restart Margin.' })
  })
  it('restart asks again about notes before quitting', async () => {
    const r = recorder()
    const { d, calls } = deps()
    await restart(d, r.set)
    expect(calls).toEqual(['readyToQuit', 'relaunch'])
    expect(r.states).toEqual([])
  })
})

describe('progress', () => {
  const working: ReleaseState = { kind: 'working', phase: 'downloading', version: '0.3.0' }
  it('moves a running install through verifying and installing', () => {
    expect(releaseLabel(working)).toBe('Downloading 0.3.0…')
    expect(releaseLabel(withPhase(working, 'verifying'))).toBe('Verifying 0.3.0…')
    expect(releaseLabel(withPhase(working, 'installing'))).toBe('Installing 0.3.0…')
  })
  it('ignores events outside an install and phases it does not know', () => {
    expect(withPhase(IDLE, 'installing')).toBe(IDLE)
    const failed: ReleaseState = { kind: 'failed', message: 'x' }
    expect(withPhase(failed, 'verifying')).toBe(failed)
    expect(withPhase(working, 'done')).toBe(working)
    expect(withPhase(working, 'toString')).toBe(working)
    expect(withPhase(working, 3)).toBe(working)
  })
  it('a check or an install in flight is busy', () => {
    expect(isBusy({ kind: 'checking' })).toBe(true)
    expect(isBusy(working)).toBe(true)
    expect(isBusy(IDLE)).toBe(false)
    expect(isBusy({ kind: 'available', check: newer })).toBe(false)
    expect(isBusy({ kind: 'installed', version: '0.3.0' })).toBe(false)
    expect(releaseLabel(IDLE)).toBeNull()
    expect(releaseLabel({ kind: 'checking' })).toBe('Checking for update…')
  })
  it('turns any rejection into text', () => {
    expect(errorText(new Error('a'))).toBe('a')
    expect(errorText('b')).toBe('b')
    expect(errorText(42)).toBe('42')
  })
})
