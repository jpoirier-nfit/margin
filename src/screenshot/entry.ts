import { mockConvertFileSrc, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { EXPANDED, handler, ROOT, SELECTED } from './fake'

localStorage.clear()
localStorage.setItem(
  'margin.state.v1',
  JSON.stringify({ root: ROOT, recents: [ROOT], selected: SELECTED, respectIgnore: true, expanded: EXPANDED }),
)
mockConvertFileSrc('macos')
mockWindows('main')
mockIPC(handler, { shouldMockEvents: true })
void import('../main')
