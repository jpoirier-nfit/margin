import { beforeEach, describe, expect, it, vi } from 'vitest'

/** A stand-in DOM element: a tag, the selectors it matches, and its place in the tree. */
class El {
  isContentEditable = false
  dataset: Record<string, string> = {}
  parent: El | null = null
  constructor(public tagName: string, private matches: string[] = [], private children: El[] = [], public name = tagName) {
    for (const c of children) c.parent = this
  }
  closest(selector: string): El | null {
    return this.matches.includes(selector) ? this : (this.parent?.closest(selector) ?? null)
  }
  querySelector(selector: string): El | null {
    for (const c of this.children) {
      const hit = c.matches.includes(selector) ? c : c.querySelector(selector)
      if (hit) return hit
    }
    return null
  }
}

const state = vi.hoisted(() => ({
  master: true,
  /** The names of what was selected; the page-wide command records EVERYTHING. */
  selected: [] as string[],
  treeSelections: [] as string[],
  activePanel: undefined as unknown,
  onKey: undefined as ((e: unknown) => void) | undefined,
}))
const doc = {
  activeElement: null as El | null,
  execCommand: vi.fn((cmd: string) => void (cmd === 'selectAll' && state.selected.push('EVERYTHING'))),
  getSelection: () => ({ selectAllChildren: (el: El) => void state.selected.push(el.name) }),
  querySelector: () => null,
}
vi.stubGlobal('HTMLElement', El)
vi.stubGlobal('CSS', { escape: (s: string) => s })
vi.stubGlobal('document', doc)
vi.stubGlobal('window', { addEventListener: (_: string, fn: (e: unknown) => void) => (state.onKey = fn), removeEventListener: () => {} })

vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), useEffect: (run: () => void) => void run() }))
vi.mock('./dock', () => ({ getDock: () => ({ activePanel: state.activePanel }) }))
vi.mock('./fileOpsStore', () => ({
  undo: async () => {}, redo: async () => {}, dismissToast: () => {}, getFileOps: () => ({}), useFileOps: () => ({}),
  setSelection: (pane: string) => void state.treeSelections.push(pane),
}))
vi.mock('./hiddenStore', () => ({ useHidden: () => ({}) }))
vi.mock('./settingsStore', () => ({ getSettings: () => ({ fileOps: { master: state.master } }), useSettings: () => ({}) }))

const { editCommand, useFileOpsShortcuts } = await import('../FileOpsUI')

/** A pane showing one document named `name`, with a header button outside the document. */
function docPane(name: string) {
  const text = new El('PRE')
  const field = new El('TEXTAREA')
  const body = new El('DIV', ['[data-sel-path]'], [text, field], name)
  const button = new El('BUTTON')
  const pane = new El('DIV', [], [new El('DIV', ['.viewer'], [button, body])], `${name} pane`)
  return { text, field, body, button, pane, panel: { view: { content: { element: pane } } } }
}

const press = (over: object = {}) => {
  const e = { key: 'a', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, preventDefault: vi.fn(), ...over }
  state.onKey!(e)
  return e.preventDefault.mock.calls.length
}

let clock = 1_000_000
beforeEach(() => {
  clock += 10_000
  vi.spyOn(Date, 'now').mockReturnValue(clock)
  state.master = true
  state.selected = []
  state.treeSelections = []
  state.activePanel = undefined
  doc.activeElement = null
  useFileOpsShortcuts()
})

describe('Select All with a document focused', () => {
  it.each([true, false])('selects a single document, not the page (file operations on: %s)', (master) => {
    state.master = master
    const one = docPane('one')
    state.activePanel = one.panel
    doc.activeElement = one.body
    editCommand('selectAll')
    expect(state.selected).toEqual(['one'])
  })

  it('selects only the focused one of two split panes', () => {
    const [left, right] = [docPane('left'), docPane('right')]
    state.activePanel = right.panel
    doc.activeElement = left.text
    editCommand('selectAll')
    state.activePanel = left.panel
    doc.activeElement = right.text
    editCommand('selectAll')
    expect(state.selected).toEqual(['left', 'right'])
  })

  it('selects the document when a button in its header has focus', () => {
    doc.activeElement = docPane('one').button
    editCommand('selectAll')
    expect(state.selected).toEqual(['one'])
  })

  it('takes the active pane when focus is on no document, and nothing when there is none', () => {
    const [left, right] = [docPane('left'), docPane('right')]
    state.activePanel = right.panel
    doc.activeElement = new El('BODY', [], [left.pane, right.pane])
    editCommand('selectAll')
    state.activePanel = undefined
    editCommand('selectAll')
    expect(state.selected).toEqual(['right'])
  })

  it('stays inside an active pane that shows no document', () => {
    state.activePanel = { view: { content: { element: new El('DIV', [], [], 'git pane') } } }
    editCommand('selectAll')
    expect(state.selected).toEqual(['git pane'])
  })
})

describe('the select all keys', () => {
  it.each([{ metaKey: true }, { ctrlKey: true }])('%o selects the focused document and stops the page\'s own', (mods) => {
    state.activePanel = docPane('left').panel
    doc.activeElement = docPane('right').body
    const prevented = press(mods)
    expect([state.selected, prevented]).toEqual([['right'], 1])
  })

  it('leaves text fields, web pages, other keys and handled presses alone', () => {
    const one = docPane('one')
    state.activePanel = one.panel
    const cases: [El, object][] = [
      [one.field, { metaKey: true }],
      [new El('IFRAME', ['[data-web-pane]']), { metaKey: true }],
      [one.body, {}],
      [one.body, { metaKey: true, shiftKey: true }],
      [one.body, { metaKey: true, altKey: true }],
      [one.body, { metaKey: true, defaultPrevented: true }],
    ]
    for (const [el, over] of cases) {
      doc.activeElement = el
      expect(press(over)).toBe(0)
    }
    expect(state.selected).toEqual([])
  })
})

describe('what keeps its own Select All', () => {
  it('a text field in a document uses the native command', () => {
    doc.activeElement = docPane('one').field
    doc.execCommand.mockClear()
    editCommand('selectAll')
    expect(doc.execCommand).toHaveBeenCalledExactlyOnceWith('selectAll')
  })

  it('the files tree selects its rows', () => {
    const tree = new El('DIV', ['[data-tree-pane]'])
    tree.dataset.treePane = 'tree'
    doc.activeElement = tree
    editCommand('selectAll')
    expect([state.treeSelections, state.selected]).toEqual([['tree'], []])
  })
})
