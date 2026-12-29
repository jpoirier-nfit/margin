import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tauri = vi.hoisted(() => ({ calls: [] as { cmd: string; args: unknown }[] }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: unknown) => {
    tauri.calls.push({ cmd, args })
    return null
  },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('./api', () => ({
  api: {
    stat: async () => ({ size: 1 }),
    canonicalize: async (p: string) => p,
    listDir: async () => [],
    watchRoot: async () => undefined,
    gitStatus: async () => ({}),
    gitRepoRoot: async () => null,
    gitReposUnder: async () => ({ repos: [], truncated: false }),
    gitCancelRepoScan: async () => undefined,
  },
}))
// Hoisted: the bridge loads the settings store, which reads localStorage as it is imported.
vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} }))

import { MarkdownView } from '../panes/MarkdownView'
import { SourceLineMark } from '../panes/LineMark'
import { bridgeSnapshot, openFromBridge, startBridge } from './bridge'
import { getLineMarker, setLineMarker } from './lineMarker'
import { lineAtY, lineInBlock, markerFromClick, trackLineMarker } from './lineMarkerDom'
import { openFile, setRoot, subscribe } from './store'

type Fake = Record<string, unknown>
/** An element whose `closest` finds only what `near` lists. */
const element = (near: Record<string, unknown>, more: Fake = {}): Fake => ({ closest: (s: string) => near[s] ?? null, ...more })
const host = (path: string) => ({ dataset: { selPath: path } })

/** A click in a source view of five lines: text from y 108, 18px a line. */
function sourceClick(path: string, y: number, over: Fake = {}, fileLines = true) {
  const src = { textContent: 'a\nb\nc\nd\ne', getBoundingClientRect: () => ({ top: 100 }) }
  const code = { querySelector: () => (fileLines ? src : null) }
  return { button: 0, clientX: 5, clientY: y, target: element({ '[data-sel-path]': host(path), '.code': code }), ...over } as unknown as MouseEvent
}

/** A click in a rendered block from `start` to `end`, with `before` as the block's text ahead of the caret. */
function renderedClick(path: string, start: number, end: number, before: string, near: Fake = {}) {
  const block: Fake = { dataset: { line: String(start), lineEnd: String(end) } }
  const text = { nodeType: 3, parentElement: element({ '[data-line]': block }) }
  block.contains = (n: unknown) => n === text
  const doc = {
    getSelection: () => ({ isCollapsed: true }),
    caretRangeFromPoint: () => ({ startContainer: text, startOffset: 0 }),
    createRange: () => ({ setStart: () => {}, setEnd: () => {}, toString: () => before }),
  } as unknown as Document
  const e = { button: 0, clientX: 5, clientY: 5, target: element({ '[data-sel-path]': host(path), '[data-line]': block, ...near }) } as unknown as MouseEvent
  return { e, doc }
}

const selection = { isCollapsed: true }
let click: (e: MouseEvent) => void = () => {}
beforeEach(() => {
  selection.isCollapsed = true
  tauri.calls = []
  vi.stubGlobal('getComputedStyle', () => ({ paddingTop: '8px', lineHeight: '18px' }))
  vi.stubGlobal('document', {
    querySelector: () => null,
    getSelection: () => selection,
    addEventListener: (_: string, l: typeof click) => (click = l),
    removeEventListener: () => {},
  })
  setLineMarker(null)
})
afterEach(() => vi.useRealTimers())

describe('a click in a source view', () => {
  it('marks the line under it, kept inside the file', () => {
    expect(markerFromClick(sourceClick('/a/n.md', 145))).toEqual({ path: '/a/n.md', line: 3 })
    expect([lineAtY(0, 108, 18, 5), lineAtY(108, 108, 18, 5), lineAtY(126, 108, 18, 5), lineAtY(999, 108, 18, 5)]).toEqual([1, 1, 2, 5])
  })

  it('marks nothing where the text is not the file\'s own, or outside a viewer', () => {
    expect(markerFromClick(sourceClick('/a/x.json', 145, {}, false))).toBeNull()
    expect(markerFromClick(sourceClick('/a/n.md', 145, { target: element({}) }))).toBeNull()
  })

  it('leaves selecting, modifier clicks, other buttons and links alone', () => {
    for (const over of [{ metaKey: true }, { shiftKey: true }, { button: 2 }, { defaultPrevented: true }])
      expect(markerFromClick(sourceClick('/a/n.md', 145, over))).toBeNull()
    selection.isCollapsed = false
    expect(markerFromClick(sourceClick('/a/n.md', 145))).toBeNull()
    const link = renderedClick('/a/n.md', 1, 1, '', { 'a, button, input, textarea, select, summary, audio, video': {} })
    expect(markerFromClick(link.e, link.doc)).toBeNull()
  })
})

describe('a click in rendered Markdown', () => {
  it('marks the file line inside the block, never past its end', () => {
    const { e, doc } = renderedClick('/a/n.md', 7, 9, 'first\nsec')
    expect(markerFromClick(e, doc)).toEqual({ path: '/a/n.md', line: 8 })
    expect(lineInBlock({ line: '7', lineEnd: '9' }, '\n\n\n\n')).toBe(9)
    expect(lineInBlock({}, 'x')).toBeNull()
  })

  it('has blocks that carry their file lines; a fenced block starts after its fence', () => {
    const md = '# T\n\none\ntwo\n\n- a\n- b\n\n```js\nx\ny\n```\n\n    in\n\n| h |\n| - |\n| c |'
    const html = renderToStaticMarkup(<MarkdownView text={md} path="/a/n.md" root="/a" lineMarks />)
    for (const part of [
      /<h1[^>]* data-line="1" data-line-end="1">T/, /<p data-line="3" data-line-end="4">one\ntwo/, /<li data-line="6" data-line-end="6">a/,
      /<li data-line="7" data-line-end="7">b/, /<pre data-line="10" data-line-end="11" data-block="9 12"><code[^>]*>x/, /<table data-block="16 18">/, /<pre data-line="14" data-line-end="14"><code>in/,
      /<tr data-line="16" data-line-end="16"><th>h/, /<tr data-line="18" data-line-end="18"><td>c/,
    ]) expect(html).toMatch(part)
  })

  it('has no lines in the note editor\'s preview, whose text may be unsaved', () => {
    expect(renderToStaticMarkup(<MarkdownView text="x" path="/a/n.md" root="/a" />)).not.toContain('data-line')
  })
})

describe('the marker', () => {
  it('shows on the clicked line of its own file only', () => {
    setLineMarker({ path: '/a/n.md', line: 3 })
    expect(renderToStaticMarkup(<SourceLineMark path="/a/n.md" lines={5} />)).toContain('top:calc(8px + 2 * 1.5em)')
    expect(renderToStaticMarkup(<SourceLineMark path="/a/other.md" lines={5} />)).toBe('')
    expect(renderToStaticMarkup(<SourceLineMark path="/a/n.md" lines={2} />)).toBe('')
  })

  it.each([
    ['the owner', (p: string) => openFile(p, true)],
    ['the AI', (p: string) => openFromBridge(p)],
  ])('is reported with its file and line in a tab opened by %s', async (_who, open) => {
    await setRoot('/a')
    open('/a/n.md')
    const off = trackLineMarker()
    click(sourceClick('/a/n.md', 145))
    expect(bridgeSnapshot(false).marker).toEqual({ path: '/a/n.md', line: 3 })
    selection.isCollapsed = false
    click(sourceClick('/a/n.md', 109))
    expect(bridgeSnapshot(false).marker).toEqual({ path: '/a/n.md', line: 3 })
    off()
  })

  it('is pushed to the bridge after a click and dropped when its file is no longer shown', async () => {
    await setRoot('/a')
    openFile('/a/n.md', true)
    vi.useFakeTimers()
    const stop = startBridge(subscribe)
    const last = () => {
      const reports = tauri.calls.filter((c) => c.cmd === 'bridge_report_state')
      return (reports[reports.length - 1]?.args as { snapshot: Fake }).snapshot.marker
    }
    vi.advanceTimersByTime(400)
    expect(last()).toBeNull()
    setLineMarker({ path: '/a/n.md', line: 2 })
    vi.advanceTimersByTime(400)
    expect(last()).toEqual({ path: '/a/n.md', line: 2 })
    openFile('/a/other.md', true)
    expect(getLineMarker()).toBeNull()
    // Long enough for the 1 s poll, which restarts the push's debounce.
    vi.advanceTimersByTime(700)
    expect(last()).toBeNull()
    stop()
  })
})
