import { mockConvertFileSrc, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { EXPANDED, handler, NOTE, PINNED, ROOT, SELECTED } from './fake'

const scene = new URLSearchParams(location.search).get('scene')
const DOCK_SCENES = ['float', 'dragover', 'balance', 'maximize', 'minimums', 'ops', 'dragover-light', 'popups']

/** Drives the real dockview through the layout operations; `ops` records what happened in data-proof. */
async function dockScene(name: string) {
  const dock = await import('../lib/dock')
  const api = dock.getDock()!
  const group = (id: string) => api.getPanel(id)!.group
  const widths = () => Object.fromEntries(api.groups.map((g) => [g.panels[0]?.id, Math.round(g.width)]))
  if (name === 'float') {
    api.addFloatingGroup(api.getPanel('recent')!, { x: 420, y: 60, width: 560, height: 330 })
    api.addFloatingGroup(api.getPanel('changes')!, { x: 760, y: 360, width: 420, height: 260 })
  }
  if (name === 'popups') {
    // A floating pane and a sash under the View menu and a tree context menu: both popups must cover them.
    group('tree').api.setSize({ width: 240 })
    api.addFloatingGroup(api.getPanel('recent')!, { x: 1000, y: 120, width: 520, height: 300 })
    setTimeout(() => {
      ;[...document.querySelectorAll('button')].find((b) => b.textContent === 'View')?.click()
      const row = [...document.querySelectorAll<HTMLElement>('.tree-row')].find((r) => r.querySelector('.name')?.textContent === 'tests')
      const r = row?.getBoundingClientRect()
      if (row && r) row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 230, clientY: r.top + 4 }))
    }, 300)
  }
  if (name === 'balance') {
    group('tree').api.setSize({ width: 520 })
    group('recent').api.setSize({ width: 300 })
    setTimeout(() => dock.balanceLayout(api), 300)
  }
  if (name === 'maximize') api.maximizeGroup(api.getPanel('viewer')!)
  if (name === 'minimums') {
    group('tree').api.setSize({ width: 40 })
    group('recent').api.setSize({ width: 40 })
  }
  if (name.startsWith('dragover')) {
    const tab = document.querySelector('.dv-tab') as HTMLElement
    const target = group('viewer').element.querySelector('.dv-content-container, .dv-groupview') as HTMLElement
    const r = target.getBoundingClientRect()
    const fire = (el: Element, type: string, x: number, y: number) =>
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: x, clientY: y }))
    fire(tab, 'dragstart', 0, 0)
    for (const type of ['dragenter', 'dragover']) fire(target, type, r.left + 40, r.top + r.height / 2)
  }
  if (name === 'ops') {
    const proof: Record<string, unknown> = {}
    const ids = () => api.panels.map((p) => p.id)
    proof.minimums = Object.fromEntries(api.groups.map((g) => [g.panels[0]?.id, [g.minimumWidth, g.minimumHeight]]))
    api.addPanel({ id: 'tree:9', component: 'tree', title: 'Files', position: { referencePanel: 'viewer', direction: 'below' } })
    proof.addBelow = api.getPanel('tree:9')!.group !== group('viewer')
    api.getPanel('tree:9')!.api.moveTo({ group: group('viewer'), position: 'center' })
    proof.moveToTab = api.getPanel('tree:9')!.group === group('viewer')
    dock.floatPane(api, api.getPanel('recent')!)
    const floating = () => api.groups.filter((g) => g.api.location.type === 'floating').length
    proof.floating = floating()
    const saved = JSON.parse(JSON.stringify(api.toJSON()))
    proof.savedFloating = saved.floatingGroups
    saved.floatingGroups[0].position = { left: 5000, top: 5000, width: 400, height: 300 }
    api.fromJSON(saved)
    dock.applyMinimums(api)
    await new Promise((r) => setTimeout(r, 300))
    proof.afterReload = { floating: floating(), panels: ids().length }
    const host = document.querySelector('.dock') as HTMLElement
    const fg = api.groups.find((g) => g.api.location.type === 'floating')!
    const box = fg.element.closest('.dv-resize-container')!.getBoundingClientRect()
    const h = host.getBoundingClientRect()
    proof.restoredInside = box.right <= h.right + 1 && box.bottom <= h.bottom + 1
    proof.floatBox = { left: box.left - h.left, top: box.top - h.top, host: [h.width, h.height] }
    const dockBefore = api.groups.length
    dock.dockAllFloating(api)
    proof.docked = { floating: floating(), groupsBefore: dockBefore, groupsAfter: api.groups.length, recentNextTo: group('recent') === group('viewer') ? 'viewer(tab!)' : 'own group' }
    dock.balanceLayout(api)
    proof.widthsBalanced = widths()
    proof.hasMax = (api.maximizeGroup(api.getPanel('viewer')!), api.hasMaximizedGroup())
    api.exitMaximizedGroup()
    document.querySelector('.dv-default-tab .dv-default-tab-content')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    proof.tabDoubleClickMaximizes = api.hasMaximizedGroup()
    api.exitMaximizedGroup()
    const sash = document.querySelector('.dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash') as HTMLElement
    group('tree').api.setSize({ width: 600 })
    const before = group('tree').width
    sash.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    proof.sashDoubleClick = { before, after: group('tree').width, viewer: group('viewer').width }
    document.body.dataset.proof = JSON.stringify(proof)
  }
}

/** File operations in the tree: a multi-selection being dragged, its context menu, the conflict question,
 *  the Settings popup and the Undo toast. */
async function filesScene(name: string) {
  const ops = await import('../lib/fileOpsStore')
  const row = (rel: string) => document.querySelector<HTMLElement>(`[data-tree-pane="tree"] [data-path="${ROOT}/${rel}"]`)!
  const picked = ['src/pages/Home.tsx', 'src/pages/Pricing.tsx', 'src/components/Sidebar.tsx']
  if (name === 'files-drag' || name === 'files-menu') {
    const paths = (name === 'files-drag' ? picked : picked.slice(0, 2)).map((r) => `${ROOT}/${r}`)
    ops.setSelection('tree', { paths, anchor: paths[0] })
    await new Promise((r) => setTimeout(r, 100))
  }
  if (name === 'files-drag') {
    const from = row(picked[1])
    const over = row('docs')
    const r = over.getBoundingClientRect()
    const fire = (el: Element, type: string, x: number, y: number) =>
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: x, clientY: y }))
    fire(from, 'dragstart', 0, 0)
    fire(over, 'dragover', r.left + 60, r.top + r.height / 2)
    // The drag image only exists inside a real drag; draw the same element where the pointer is.
    const ghost = document.createElement('div')
    ghost.className = 'drag-ghost'
    ghost.textContent = 'Pricing.tsx'
    const badge = document.createElement('span')
    badge.className = 'drag-count'
    badge.textContent = String(picked.length)
    ghost.appendChild(badge)
    Object.assign(ghost.style, { top: `${r.top + 18}px`, left: `${r.left + 120}px`, opacity: '0.92' })
    document.body.appendChild(ghost)
  }
  if (name === 'files-menu') {
    const el = row(picked[1])
    const r = el.getBoundingClientRect()
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 90, clientY: r.top + r.height / 2 }))
  }
  if (name === 'files-conflict') {
    const from = ['launch-plan.md', 'meeting-notes.md', 'roadmap.md'].map((n) => `${ROOT}/assets/${n}`)
    void ops.transfer(ROOT, 'move', from, `${ROOT}/docs`, 'tree')
  }
  if (name.startsWith('files-settings')) [...document.querySelectorAll('button')].find((b) => b.textContent === 'Settings')?.click()
  if (name === 'files-toast') {
    const sources = picked.slice(0, 2).map((r) => `${ROOT}/${r}`)
    await ops.perform(ROOT, { op: 'move', sources, destDir: `${ROOT}/src/components`, conflict: 'keep_both' })
  }
}

/** The AI's split pane, annotated through the pane tools' UI path: a highlighted range with a note, a span, a box, an
 *  arrow and a label. `data-proof` holds the operation results and the model the bridge would get. */
async function paneScene() {
  const dock = await import('../lib/dock')
  const panes = await import('../lib/paneControlStore')
  const path = `${ROOT}/src/lib/api.ts`
  dock.openSplitPane(path, 'right', false)
  const ready = () => panes.getPane(path)?.loaded && document.querySelector('.pane-body .code .src[data-file-lines]')
  for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 50))
  await new Promise((r) => setTimeout(r, 300))
  const reply = panes.handlePaneRequest({
    id: 1,
    path,
    stopOnError: false,
    ops: [
      { op: 'highlight', id: 'retry', line: 12, toLine: 16, startCol: null, endCol: null, colour: 'yellow', note: null },
      { op: 'highlight', id: 'status', line: 15, toLine: 15, startCol: 10, endCol: 25, colour: 'red', note: '4xx: no retry' },
      { op: 'draw', id: 'type', shape: 'box', anchor: 'lines', points: [{ line: 5, col: 0 }, { line: 9, col: 0 }], colour: 'blue', width: 2, text: null },
      { op: 'draw', id: 'why', shape: 'label', anchor: 'lines', points: [{ line: 10, col: 2 }], colour: 'green', width: 2, text: 'three tries, then it gives up' },
      { op: 'draw', id: 'point', shape: 'arrow', anchor: 'lines', points: [{ line: 10, col: 33 }, { line: 12, col: 33 }], colour: 'green', width: 2.5, text: null },
    ],
  }, () => true)
  document.body.dataset.proof = JSON.stringify(reply)
}

localStorage.clear()
/** Files views: two more views (one of the same root), and the strip's "+" menu or the toolbar options menu with
 *  Recent roots open. */
async function viewsScene(name: string) {
  const dock = await import('../lib/dock')
  dock.addFilesPane(`${ROOT}/src`)
  dock.addFilesPane(ROOT)
  await new Promise((r) => setTimeout(r, 300))
  if (name === 'views-plus') {
    const plus = document.querySelector<HTMLButtonElement>('[aria-label="New files view"]')
    plus?.click()
    await new Promise((r) => setTimeout(r, 100))
    document.querySelector('[data-nav="2"]')?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  }
  if (name.startsWith('views-options')) {
    document.querySelector<HTMLButtonElement>('[aria-label="Files options"]')?.click()
    await new Promise((r) => setTimeout(r, 100))
    document.querySelector('[data-nav="1"]')?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  }
}

localStorage.setItem('margin.theme.v1', scene === 'light' || scene === 'dragover-light' || scene === 'files-settings-light' || scene === 'views-options-light' ? 'light' : 'dark')
const tab = (rel: string, permanent: boolean) => ({ path: `${ROOT}/${rel}`, permanent })
const docTabs = {
  tabs: [
    tab('docs/launch-plan.md', true), tab('src/components/Header.tsx', true), tab('docs/meeting-notes.md', true),
    { ...tab('src/lib/api.ts', true), source: 'claude' }, tab('data/signups.csv', true), tab('src/pages/Pricing.tsx', false),
  ],
  active: NOTE,
}
localStorage.setItem(
  'margin.state.v1',
  JSON.stringify({ root: ROOT, recents: scene?.startsWith('views-') ? [ROOT, `${ROOT}/src`, '/Users/demo/notes', '/Volumes/Archive/clients'] : [ROOT], selected: scene === 'notes' ? NOTE : scene === 'doctabs' ? NOTE : scene === 'repos' ? null : SELECTED, respectIgnore: true, expanded: EXPANDED,
    pinsByRoot: scene === 'pins' || scene === 'light' ? { [ROOT]: PINNED } : scene === 'doctabs' ? { [ROOT]: [SELECTED] } : {},
    tabsByRoot: scene === 'doctabs' ? { [ROOT]: docTabs } : {} }),
)
if (scene === 'fetcherror') localStorage.setItem('margin.gitauth.v1', JSON.stringify({ sshAgent: true }))
if (scene === 'authdialog') {
  localStorage.setItem(
    'margin.gitauth.v1',
    JSON.stringify({ enabled: true, op: true, opRef: 'op://Private/demo-token/credential', sshAgent: true, hosts: ['github.com', 'git.example.com'] }),
  )
}
if (scene?.startsWith('web')) {
  // A page served by `python3 -m http.server 8080 --bind 127.0.0.1` (see docs/WEB-PANES.md); web-down has none.
  localStorage.setItem('margin.settings.v1', JSON.stringify({ webBookmarks: [
    { id: 'b1', name: 'Build status', url: 'http://127.0.0.1:8080/', locked: true },
    { id: 'b2', name: 'Docs preview', url: 'http://localhost:8081/', locked: false },
  ] }))
}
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
  if (scene === 'git' || scene === 'repos' || scene === 'fetcherror') {
    // The Git tab shares a group with Recent; bring it forward.
    setTimeout(() => {
      const tab = [...document.querySelectorAll<HTMLElement>('.dv-tab *, .dv-tab')]
        .find((t) => t.children.length === 0 && t.textContent?.trim() === 'Git')
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        tab?.dispatchEvent(new MouseEvent(type, { bubbles: true }))
      }
      if (scene === 'fetcherror') {
        // Rendering does not advance with the virtual clock, so wait for the button itself.
        const observer = new MutationObserver(() => {
          const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Update from remote')
          if (!button) return
          observer.disconnect()
          button.click()
        })
        observer.observe(document.body, { childList: true, subtree: true })
      }
    }, 800)
  }
  if (scene === 'hidden') {
    setTimeout(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'View')?.click(), 800)
  }
  if (scene === 'authdialog') {
    const auth = await import('../lib/gitAuth')
    setTimeout(() => {
      auth.openGitAuthDialog()
      setTimeout(() => document.querySelector<HTMLButtonElement>('.auth-route button')?.click(), 200)
    }, 800)
    return
  }
  if (scene === 'web' || scene === 'web-down') {
    const dock = await import('../lib/dock')
    const { getSettings } = await import('../lib/settingsStore')
    return void setTimeout(() => dock.openWebPane(scene === 'web' ? 'b1' : 'b2', getSettings().webBookmarks), 800)
  }
  if (scene === 'web-settings') return void setTimeout(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Settings')?.click(), 800)
  if (scene && DOCK_SCENES.includes(scene)) return void setTimeout(() => dockScene(scene), 800)
  if (scene?.startsWith('files-')) return void setTimeout(() => filesScene(scene), 800)
  if (scene?.startsWith('views-')) return void setTimeout(() => viewsScene(scene), 800)
  if (scene === 'panectl') return void setTimeout(() => paneScene(), 800)
  if (scene !== 'notes' && scene !== 'create' && scene !== 'search' && scene !== 'doctabs') return
  const store = await import('../lib/store')
  if (scene === 'doctabs') {
    store.setEditPath(NOTE)
    setTimeout(() => store.setNoteDirty(NOTE, true), 1500)
  }
  if (scene === 'notes') store.setEditPath(NOTE)
  if (scene === 'search') setTimeout(() => store.requestSearch({ mode: 'both', query: 'header' }), 800)
  if (scene === 'create') store.setCreating({ parent: `${ROOT}/docs`, kind: 'note' })
})
