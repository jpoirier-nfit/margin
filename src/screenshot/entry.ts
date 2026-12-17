import { mockConvertFileSrc, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { EXPANDED, handler, NOTE, PINNED, ROOT, SELECTED } from './fake'

const scene = new URLSearchParams(location.search).get('scene')

localStorage.clear()
localStorage.setItem('margin.theme.v1', scene === 'light' ? 'light' : 'dark')
const HEADER = `${ROOT}/src/components/Header.tsx`
const tab = (rel: string, permanent: boolean) => ({ path: `${ROOT}/${rel}`, permanent })
const docTabs = {
  tabs: [
    tab('docs/launch-plan.md', true), tab('src/components/Header.tsx', true), tab('docs/meeting-notes.md', true),
    tab('src/lib/api.ts', true), tab('data/signups.csv', true), tab('src/pages/Pricing.tsx', false),
  ],
  active: HEADER,
}
localStorage.setItem(
  'margin.state.v1',
  JSON.stringify({ root: ROOT, recents: [ROOT], selected: scene === 'notes' ? NOTE : scene === 'doctabs' ? HEADER : SELECTED, respectIgnore: true, expanded: EXPANDED,
    pinsByRoot: scene === 'pins' || scene === 'light' ? { [ROOT]: PINNED } : scene === 'doctabs' ? { [ROOT]: [SELECTED] } : {},
    tabsByRoot: scene === 'doctabs' ? { [ROOT]: docTabs } : {} }),
)
mockConvertFileSrc('macos')
mockWindows('main')
mockIPC(handler, { shouldMockEvents: true })
void import('../main').then(async () => {
  if (scene === 'diff') {
    const git = await import('../lib/gitStore')
    git.openDiff(`${ROOT}/src/components/Header.tsx`)
  }
  if (scene === 'reopen' || scene === 'tabs') {
    const dock = await import('../lib/dock')
    setTimeout(() => {
      if (scene === 'tabs') return dock.addFilesPane(ROOT)
      dock.togglePane('viewer')
      setTimeout(() => dock.togglePane('viewer'), 500)
    }, 800)
    return
  }
  if (scene !== 'notes' && scene !== 'create' && scene !== 'search' && scene !== 'doctabs') return
  const store = await import('../lib/store')
  if (scene === 'doctabs') store.setNoteDirty(NOTE, true)
  if (scene === 'notes') store.setEditPath(NOTE)
  if (scene === 'search') setTimeout(() => store.requestSearch({ mode: 'both', query: 'header' }), 800)
  if (scene === 'create') store.setCreating({ parent: `${ROOT}/docs`, kind: 'note' })
})
