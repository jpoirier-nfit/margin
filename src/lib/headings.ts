import type { Element, ElementContent, Root, RootContent } from 'hast'

/**
 * Heading ids in rendered Markdown carry this prefix, the one GitHub and `remark-rehype` footnotes use, so a heading
 * named like an app element or a window global (`root`, `location`) never shares its id.
 */
export const HEADING_ID_PREFIX = 'user-content-'

/** GitHub's heading slug: lower case, every character that is not a letter, mark, number, connector punctuation,
 *  space or hyphen dropped, then each space turned into a hyphen. */
export function slug(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-')
}

/** Slugs for one document: a repeated slug gets `-1`, `-2` and so on, as on GitHub. */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>()
  return (text) => {
    const base = slug(text)
    let result = base
    while (seen.has(result)) {
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      result = `${base}-${n}`
    }
    seen.set(result, 0)
    return result
  }
}

const HEADING = /^h[1-6]$/

function textOf(node: Root | RootContent | ElementContent): string {
  if (node.type === 'text') return node.value
  if ('children' in node) return node.children.map(textOf).join('')
  return ''
}

/** A rehype plugin that gives every heading the prefixed GitHub slug of its text as its id; an empty slug gives none. */
export function rehypeHeadingIds() {
  return (tree: Root) => {
    const next = slugger()
    const visit = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue
        if (HEADING.test(child.tagName)) {
          const id = next(textOf(child))
          if (id) child.properties = { ...child.properties, id: HEADING_ID_PREFIX + id }
        } else visit(child)
      }
    }
    visit(tree)
  }
}

/** The element id a `#fragment` link points at: the prefixed slug, or the fragment itself when it carries the prefix. */
export const headingElementId = (fragment: string) =>
  fragment.startsWith(HEADING_ID_PREFIX) ? fragment : HEADING_ID_PREFIX + fragment

interface Scrollable {
  id: string
  scrollIntoView(options?: ScrollIntoViewOptions): void
}
export interface HeadingContainer {
  querySelectorAll(selector: '[id]'): ArrayLike<Scrollable>
}

/**
 * Scrolls `container` to the element `#fragment` names, matching ids by exact text (never a CSS selector built from
 * the fragment), then lower case. Only elements inside the container count, so two previews on screen never
 * scroll each other. Returns whether it found one.
 */
export function scrollToHeading(container: HeadingContainer, fragment: string): boolean {
  const want = headingElementId(fragment)
  const all = Array.from(container.querySelectorAll('[id]'))
  const el = all.find((e) => e.id === want) ?? all.find((e) => e.id === want.toLowerCase())
  if (!el) return false
  el.scrollIntoView({ block: 'start' })
  return true
}
