import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({ api: {} }))
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: () => undefined, openUrl: async () => undefined }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

/** Node has no DOM. These few fields are what the finder reads; `parse` builds them from the real views' markup. */
class El {
  nodeType = 1
  childNodes: (El | Txt)[] = []
  isContentEditable = false
  constructor(public nodeName: string, public cls: string[] = [], public parentElement: El | null = null) {}
  get tagName() { return this.nodeName }
  closest(sel: string): El | null {
    return this.cls.includes(sel.slice(1)) ? this : this.parentElement?.closest(sel) ?? null
  }
  all(): El[] {
    return [this, ...this.childNodes.flatMap((c) => (c instanceof El ? c.all() : []))]
  }
  querySelector(sel: string): El | null {
    expect(sel).toBe('.code > .src, .markdown')
    return this.all().find((e) => e.cls.includes('markdown') || (e.cls.includes('src') && e.parentElement?.cls.includes('code'))) ?? null
  }
}
class Txt {
  nodeType = 3
  nodeName = '#text'
  constructor(public data: string, public parentElement: El) {}
}
vi.stubGlobal('HTMLElement', El)

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'" }
function parse(html: string): El {
  const root = new El('DIV', ['viewer-body'])
  let at = root
  for (const [, close, tag, attrs, text] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/g)) {
    if (text !== undefined) at.childNodes.push(new Txt(text.replace(/&(#?\w+);/g, (_, n: string) => ENTITIES[n]), at))
    else if (close) at = at.parentElement!
    else {
      const el = new El(tag.toUpperCase(), /class="([^"]*)"/.exec(attrs)?.[1].split(' ') ?? [], at)
      at.childNodes.push(el)
      if (!/^(br|hr|img|input)$/.test(tag)) at = el
    }
  }
  return root
}

interface FakeRange { s: [Txt, number]; e: [Txt, number] }
vi.stubGlobal('document', {
  createRange: () => {
    const r = {} as FakeRange
    return Object.assign(r, { setStart: (n: Txt, o: number) => void (r.s = [n, o]), setEnd: (n: Txt, o: number) => void (r.e = [n, o]) })
  },
})
/** The text a range covers, read back from the nodes. */
function covered(root: El, r: FakeRange): string {
  const texts = root.all().flatMap((e) => e.childNodes).filter((c): c is Txt => c instanceof Txt)
  if (r.s[0] === r.e[0]) return r.s[0].data.slice(r.s[1], r.e[1])
  const inOrder: Txt[] = []
  const walk = (e: El) => e.childNodes.forEach((c) => (c instanceof El ? walk(c) : inOrder.push(c)))
  walk(root)
  expect(texts).toHaveLength(inOrder.length)
  const [a, b] = [inOrder.indexOf(r.s[0]), inOrder.indexOf(r.e[0])]
  return r.s[0].data.slice(r.s[1]) + inOrder.slice(a + 1, b).map((t) => t.data).join('') + r.e[0].data.slice(0, r.e[1])
}

const { createFinder, findMatches, PAINT_SPAN, paintMatches, revealRange } = await import('../lib/findText')
const { FindBar, findBoxKey, findLabel, isFindKey } = await import('./FindBar')
const { MarkdownView } = await import('./MarkdownView')
const { Code } = await import('./ViewerPane')

const markdown = (text: string) => parse(renderToStaticMarkup(<MarkdownView text={text} path="/r/a.md" root="/r" lineMarks />))
const source = (text: string, path = '/r/a.ts') => parse(renderToStaticMarkup(<Code text={text} path={path} />))

function session(body: El) {
  const state = { supported: true, count: 0, current: -1 }
  const jumps: string[] = []
  const painted = { all: [] as string[], current: null as string | null }
  const finder = createFinder(body as never, (s) => void Object.assign(state, s), {
    paint: (ranges, now) => {
      painted.all = ranges.map((r) => covered(body, r as never))
      painted.current = now && covered(body, now as never)
    },
    reveal: (r) => void jumps.push(covered(body, r as never)),
  })
  return { finder, state, jumps, painted }
}

describe('finding text in the file shown', () => {
  it('finds every match in rendered Markdown, highlights them and jumps to the first', () => {
    const { finder, state, jumps, painted } = session(markdown('# Alpha one\n\nsome alpha text\n\n- item ALPHA\n'))
    finder.search('alpha')
    expect(state).toEqual({ supported: true, count: 3, current: 0 })
    expect(painted).toEqual({ all: ['Alpha', 'alpha', 'ALPHA'], current: 'Alpha' })
    expect(jumps).toEqual(['Alpha'])
  })

  it('finds text that runs through bold, links and a soft line break, but not from one block into the next', () => {
    const { finder, state, painted } = session(markdown('read **the** [guide](b.md)\nfirst\n\nend\n\nstart\n\n| a | b |\n|---|---|\n| c | d |\n'))
    finder.search('the guide first')
    expect(painted.all).toEqual(['the guide\nfirst'])
    for (const q of ['endstart', 'end start', 'cd', 'c d']) {
      finder.search(q)
      expect(state.count, q).toBe(0)
    }
  })

  it('leaves the Copy button of a code block out', () => {
    const { finder, state } = session(markdown('```\ncopy me\n```\n'))
    finder.search('copy')
    expect(state.count).toBe(1)
  })

  it('finds text across highlighted tokens in source, never the line numbers', () => {
    const { finder, state, painted } = session(source('const a = "x < y"\nconst b = 7\n'))
    finder.search('const b = 7')
    expect(painted.all).toEqual(['const b = 7'])
    finder.search('x < y')
    expect(painted.all).toEqual(['x < y'])
    finder.search('2')
    expect(state.count).toBe(0)
  })

  it('takes the query as plain text', () => {
    expect(findMatches('a.b axb (a.b)', 'a.b')).toEqual([0, 9])
    expect(findMatches('x [y] /z-\\', '[y] /z-\\')).toEqual([2])
    expect(findMatches('abc', '')).toEqual([])
    expect(findMatches('İİ ab', 'AB')).toEqual([3])
  })

  it('steps forward and back, around the ends', () => {
    const { finder, state, jumps } = session(source('x1 x2 x3', '/r/a.txt'))
    finder.search('x')
    const at = (dir: 1 | -1) => (finder.step(dir), state.current)
    expect([at(1), at(1), at(1), at(-1), at(-1)]).toEqual([1, 2, 0, 2, 1])
    expect(jumps).toHaveLength(6)
    finder.search('none')
    finder.step(1)
    expect(state).toEqual({ supported: true, count: 0, current: -1 })
  })

  it('searches again without jumping when the view changes', () => {
    const body = markdown('x\n\nx\n')
    const { finder, state, jumps } = session(body)
    finder.search('x')
    finder.step(1)
    body.childNodes = source('x', '/r/a.txt').childNodes
    finder.refresh()
    expect(state).toEqual({ supported: true, count: 1, current: 0 })
    expect(jumps).toHaveLength(2)
  })

  it('counts every match in a large file while highlighting only those near the current one', () => {
    const { finder, state, painted } = session(source('x '.repeat(5000), '/r/a.txt'))
    finder.search('x')
    expect(state.count).toBe(5000)
    expect(painted.all).toHaveLength(PAINT_SPAN + 1)
    finder.step(-1)
    expect(state.current).toBe(4999)
    expect(painted.current).toBe('x')
  })

  it.each(['<table class="csv"><tbody><tr><td>x</td></tr></tbody></table>', '<pre class="hex">x</pre>', '<div class="diffview">x</div>', '<iframe class="pdf"></iframe>', '<div class="media"></div>'])(
    'says it cannot search %s', (html) => {
      const { finder, state } = session(parse(html))
      finder.search('x')
      expect(state).toEqual({ supported: false, count: 0, current: -1 })
      expect(findLabel('x', state)).toBe('Find is not available in this view')
    })
})

describe('drawing', () => {
  it('sets the CSS highlights, the current one on top, and removes them', () => {
    const highlights = new Map<string, { ranges: unknown[]; priority: number }>()
    vi.stubGlobal('CSS', { highlights })
    vi.stubGlobal('Highlight', class { priority = 0; ranges: unknown[]; constructor(...r: unknown[]) { this.ranges = r } })
    const [a, b] = [{}, {}] as Range[]
    paintMatches([a, b], b)
    expect(highlights.get('find-match')!.ranges).toEqual([a, b])
    expect(highlights.get('find-current')).toMatchObject({ ranges: [b], priority: 1 })
    paintMatches([], null)
    expect(highlights.size).toBe(0)
  })

  it('scrolls to a match out of view and leaves one in view alone', () => {
    const body = { clientHeight: 300, scrollHeight: 5000, clientWidth: 400, scrollWidth: 400, scrollTop: 0, scrollLeft: 0, getBoundingClientRect: () => ({ top: 100, left: 0 }) }
    const range = (y: number) => ({
      startContainer: { parentElement: body },
      getBoundingClientRect: () => ({ top: y - body.scrollTop, bottom: y + 18 - body.scrollTop, left: 10, right: 50 }),
    })
    revealRange(range(200) as never, body as never)
    expect(body.scrollTop).toBe(0)
    revealRange(range(2100) as never, body as never)
    expect(body.scrollTop).toBe(1900)
  })
})

describe('keys', () => {
  const key = (p: object) => ({ key: 'f', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target: new El('DIV'), ...p }) as never

  it('Cmd-F opens find; the top search keeps Cmd-Shift-F and Cmd-K', () => {
    expect(isFindKey(key({}))).toBe(true)
    expect(isFindKey(key({ shiftKey: true }))).toBe(false)
    expect(isFindKey(key({ key: 'k' }))).toBe(false)
    expect(isFindKey(key({ metaKey: false }))).toBe(false)
  })

  it('is left alone in another text field, not in the find box', () => {
    expect(isFindKey(key({ target: new El('TEXTAREA') }))).toBe(false)
    expect(isFindKey(key({ target: new El('INPUT', [], new El('DIV', ['find-bar'])) }))).toBe(true)
  })

  it('Enter, Shift-Enter and Escape', () => {
    const box = (k: string, shiftKey = false, isComposing = false) => findBoxKey({ key: k, shiftKey, isComposing })
    expect([box('Enter'), box('Enter', true), box('Escape'), box('a'), box('Enter', false, true)]).toEqual(['next', 'previous', 'close', null, null])
  })
})

describe('the find box', () => {
  it('shows the count', () => {
    expect(findLabel('a', { supported: true, count: 12, current: 2 })).toBe('3 of 12')
    expect(findLabel('a', { supported: true, count: 0, current: -1 })).toBe('No matches')
    expect(findLabel('', { supported: true, count: 0, current: -1 })).toBe('')
  })

  it('has a field, and steps that are off without matches', () => {
    const html = renderToStaticMarkup(<FindBar body={{ current: null }} focus={1} onClose={() => {}} />)
    expect(html).toContain('placeholder="Find in this file"')
    expect(html.match(/disabled=""/g)).toHaveLength(2)
  })
})

describe('the Preview pane', () => {
  interface Pane { find: ReactElement<{ onClose: () => void; focus: number }> | null; swipes: ReactElement | null; press: (p: object) => boolean }
  let draw: () => Pane
  let viewerSwipes: unknown
  let app: { selected: string | null; editPath: string | null }
  const focused = vi.fn()

  it('reads swipes on its body while a file is shown', () => {
    expect(draw().swipes?.props).toEqual({ body: { current: { focus: focused } }, pane: viewerSwipes })
    app.selected = null
    expect(draw().swipes).toBeNull()
  })

  beforeEach(async () => {
    vi.resetModules()
    focused.mockReset()
    app = { selected: '/r/a.md', editPath: null }
    const states: unknown[] = []
    const deps: unknown[][] = []
    let slot = 0
    let effect = 0
    let pending: (() => void)[] = []
    vi.doMock('react', async (orig) => {
      const react = await orig<typeof import('react')>()
      const hooks = {
        useState: (init: unknown) => {
          const i = slot++
          if (!(i in states)) states[i] = init
          return [states[i], (v: unknown) => void (states[i] = typeof v === 'function' ? v(states[i]) : v)]
        },
        useMemo: (make: () => unknown) => make(),
        useEffect: (fn: () => void, d: unknown[]) => {
          const i = effect++
          if (deps[i]?.every((x, k) => Object.is(x, d[k]))) return
          deps[i] = d
          pending.push(fn)
        },
      }
      return { ...react, ...hooks, default: { ...react, ...hooks } }
    })
    vi.doMock('../lib/api', () => ({ api: { stat: async () => null } }))
    vi.doMock('../lib/store', async (orig) => ({
      ...(await orig<typeof import('../lib/store')>()),
      useApp: () => ({ ...app, root: '/r', tick: 0, changed: [], tabs: { tabs: [] }, pinned: [] }),
    }))
    vi.doMock('../lib/fileRev', () => ({ useFileRev: () => 0 }))
    vi.doMock('../ViewerTabs', () => ({ useTabScroll: () => ({ ref: { current: { focus: focused } }, onScroll: () => {} }), ViewerTabs: () => null, scaleSavedScrolls: () => {} }))
    vi.doMock('./DiffView', () => ({ useDiffShown: () => false, GitTabs: () => null }))
    vi.doMock('./PreviewZoom', () => ({
      TextZoom: () => null, ZoomControls: () => null, ZoomMedia: () => null, previewZoomKey: () => false, useKeepReadingPosition: () => {}, useTextZoomWheel: () => {}, viewerZoomTarget: () => null,
    }))
    const { ViewerPane } = await import('./ViewerPane')
    const bar = (await import('./FindBar')).FindBar
    const { Swipes } = await import('./SwipeLabel')
    viewerSwipes = (await import('../lib/swipePanes')).viewerSwipes
    const once = () => {
      slot = effect = 0
      const el = ViewerPane() as ReactElement<{ children: ReactElement[]; onKeyDown: (e: unknown) => void }>
      const run = pending
      pending = []
      run.forEach((f) => f())
      return el
    }
    draw = () => {
      once()
      const el = once()
      return {
        find: (el.props.children.find((c) => c && c.type === bar) as Pane['find']) ?? null,
        swipes: el.props.children.find((c) => c && c.type === Swipes) ?? null,
        press: (p) => {
          const e = { key: 'f', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target: new El('DIV'), ...p }
          const prevent = vi.fn()
          el.props.onKeyDown({ ...e, nativeEvent: e, defaultPrevented: false, preventDefault: prevent })
          return prevent.mock.calls.length > 0
        },
      }
    }
  })

  it('opens find on Cmd-F, selects the query on another, and closes on Escape with the focus back in the preview', () => {
    expect(draw().find).toBeNull()
    expect(draw().press({})).toBe(true)
    expect(draw().find!.props.focus).toBe(1)
    draw().press({})
    expect(draw().find!.props.focus).toBe(2)
    draw().press({ key: 'Escape', metaKey: false })
    expect(draw().find).toBeNull()
    expect(focused).toHaveBeenCalledTimes(1)
  })

  it('leaves the top search keys alone', () => {
    expect(draw().press({ shiftKey: true })).toBe(false)
    expect(draw().press({ key: 'k' })).toBe(false)
    expect(draw().find).toBeNull()
  })

  it('closes when another file is shown, and does not open over the note editor', () => {
    draw().press({})
    app.selected = '/r/b.md'
    expect(draw().find).toBeNull()
    app.editPath = '/r/b.md'
    expect(draw().press({})).toBe(false)
    expect(draw().find).toBeNull()
  })
})
