import { mockConvertFileSrc, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { EXPANDED, handler, NOTE, PINNED, ROOT, SELECTED } from './fake'

const scene = new URLSearchParams(location.search).get('scene')

localStorage.clear()
localStorage.setItem('margin.theme.v1', scene === 'light' ? 'light' : 'dark')
localStorage.setItem(
  'margin.state.v1',
  JSON.stringify({ root: ROOT, recents: [ROOT], selected: scene === 'notes' ? NOTE : SELECTED, respectIgnore: true, expanded: EXPANDED,
    pinsByRoot: scene === 'pins' || scene === 'light' ? { [ROOT]: PINNED } : {} }),
)
mockConvertFileSrc('macos')
mockWindows('main')
mockIPC(handler, { shouldMockEvents: true })
void import('../main').then(async () => {
  if (scene === 'diff') {
    const git = await import('../lib/gitStore')
    git.openDiff(`${ROOT}/src/components/Header.tsx`)
  }
  if (scene === 'hidden') {
    setTimeout(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'View')?.click(), 800)
  }
  if (scene !== 'notes' && scene !== 'create' && scene !== 'search') return
  const store = await import('../lib/store')
  if (scene === 'notes') store.setEditPath(NOTE)
  if (scene === 'search') setTimeout(() => store.requestSearch({ mode: 'both', query: 'header' }), 800)
  if (scene === 'create') store.setCreating({ parent: `${ROOT}/docs`, kind: 'note' })
})
