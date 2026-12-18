import type { Root } from 'hast'
import { describe, expect, it, vi } from 'vitest'
import { FOOTNOTE_ID_PREFIX, HEADING_ID_PREFIX, headingElementId, rehypeHeadingIds, scrollToHeading, slug, slugger } from './headings'

describe('slug', () => {
  it.each([
    ['Hello World', 'hello-world'],
    ['Getting started', 'getting-started'],
    ['Foo & Bar', 'foo--bar'],
    ['C++ tips', 'c-tips'],
    ['What is `npm ci`?', 'what-is-npm-ci'],
    ['snake_case and kebab-case', 'snake_case-and-kebab-case'],
    ['v0.2.1 (latest)', 'v021-latest'],
    ['Émoji 😄 here', 'émoji--here'],
    ['ÄÖÜ Straße', 'äöü-straße'],
    ['日本語の見出し', '日本語の見出し'],
    ['  two  spaces ', '--two--spaces-'],
    ['', ''],
    ['!!!', ''],
  ])('%j gives %j', (text, want) => {
    expect(slug(text)).toBe(want)
  })
})

describe('slugger', () => {
  it('numbers repeated headings -1, -2 like GitHub', () => {
    const next = slugger()
    expect(['Intro', 'Intro', 'Intro'].map(next)).toEqual(['intro', 'intro-1', 'intro-2'])
  })

  it('keeps counting past a heading that already looks numbered', () => {
    const next = slugger()
    expect(['a', 'a', 'a-1'].map(next)).toEqual(['a', 'a-1', 'a-1-1'])
  })

  it('numbers empty headings too', () => {
    const next = slugger()
    expect(['', ''].map(next)).toEqual(['', '-1'])
  })

  it('starts again for each document', () => {
    expect(slugger()('Intro')).toBe('intro')
    expect(slugger()('Intro')).toBe('intro')
  })
})

const h = (tag: string, ...text: string[]) => ({
  type: 'element' as const, tagName: tag, properties: {}, children: text.map((value) => ({ type: 'text' as const, value })),
})

describe('rehypeHeadingIds', () => {
  it('gives every heading level the prefixed slug of all its text, duplicates numbered, other elements untouched', () => {
    const tree: Root = {
      type: 'root',
      children: [
        h('h1', 'Read ', 'me'),
        h('p', 'Read me'),
        { type: 'element', tagName: 'section', properties: {}, children: [h('h2', 'Read me'), h('h6', 'Six')] },
        h('h3', ''),
        h('h7', 'Seven'),
      ],
    }
    rehypeHeadingIds()(tree)
    const ids = JSON.stringify(tree).match(/"id":"[^"]*"/g)
    expect(ids).toEqual([`"id":"${HEADING_ID_PREFIX}read-me"`, `"id":"${HEADING_ID_PREFIX}read-me-1"`, `"id":"${HEADING_ID_PREFIX}six"`])
  })

  it('keeps the id a heading already has (the footnotes label) and does not count it', () => {
    const label = { ...h('h2', 'Footnotes'), properties: { id: 'footnote-footnote-label' } }
    const tree: Root = { type: 'root', children: [label, h('h2', 'Footnotes')] }
    rehypeHeadingIds()(tree)
    expect(label.properties.id).toBe('footnote-footnote-label')
    expect(JSON.stringify(tree)).toContain(`"id":"${HEADING_ID_PREFIX}footnotes"`)
  })

  it('reads text inside inline elements of a heading', () => {
    const tree: Root = { type: 'root', children: [{ ...h('h2', 'Use '), children: [{ type: 'text', value: 'Use ' }, h('code', 'task check')] }] }
    rehypeHeadingIds()(tree)
    expect(JSON.stringify(tree)).toContain(`"id":"${HEADING_ID_PREFIX}use-task-check"`)
  })
})

describe('headingElementId', () => {
  it('prefixes a plain fragment and keeps one that already carries the heading or footnote prefix', () => {
    expect(headingElementId('intro')).toBe('user-content-intro')
    expect(headingElementId('user-content-intro')).toBe('user-content-intro')
    expect(headingElementId('footnote-fn-1')).toBe('footnote-fn-1')
    expect(headingElementId('fn-1')).toBe('user-content-fn-1')
  })

  it('the footnote prefix is not a heading id prefix', () => {
    expect(FOOTNOTE_ID_PREFIX.startsWith(HEADING_ID_PREFIX)).toBe(false)
    expect(HEADING_ID_PREFIX.startsWith(FOOTNOTE_ID_PREFIX)).toBe(false)
  })
})

describe('scrollToHeading', () => {
  const el = (id: string) => ({ id, scrollIntoView: vi.fn() })
  const container = (...els: ReturnType<typeof el>[]) => ({ querySelectorAll: vi.fn(() => els), scrollIntoView: vi.fn() })

  it('scrolls to the prefixed id inside the container only', () => {
    const intro = el('user-content-intro')
    const c = container(el('intro'), intro)
    expect(scrollToHeading(c, 'intro')).toBe(true)
    expect(intro.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    expect(c.querySelectorAll).toHaveBeenCalledWith('[id]')
  })

  it('falls back to lower case', () => {
    const intro = el('user-content-intro')
    expect(scrollToHeading(container(intro), 'Intro')).toBe(true)
    expect(intro.scrollIntoView).toHaveBeenCalled()
  })

  it('#top with no such heading scrolls to the top of the preview; a heading named Top wins', () => {
    const c = container(el('user-content-x'))
    expect(scrollToHeading(c, 'top')).toBe(true)
    expect(scrollToHeading(c, 'TOP')).toBe(true)
    expect(c.scrollIntoView).toHaveBeenCalledTimes(2)
    const top = el('user-content-top')
    const d = container(top)
    expect(scrollToHeading(d, 'top')).toBe(true)
    expect(top.scrollIntoView).toHaveBeenCalled()
    expect(d.scrollIntoView).not.toHaveBeenCalled()
    expect(scrollToHeading(c, 'topmost')).toBe(false)
  })

  it('finds nothing for an unknown or unprefixed app id, and treats selector characters as text', () => {
    const app = el('root')
    expect(scrollToHeading(container(app), 'root')).toBe(false)
    expect(scrollToHeading(container(el('user-content-x')), '"], *, [id="')).toBe(false)
    expect(app.scrollIntoView).not.toHaveBeenCalled()
  })

  it('a failed lookup scrolls nothing', () => {
    const c = container(el('user-content-x'))
    expect(scrollToHeading(c, 'nope')).toBe(false)
    expect(c.scrollIntoView).not.toHaveBeenCalled()
  })
})
