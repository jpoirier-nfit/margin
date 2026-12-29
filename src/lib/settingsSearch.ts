/** Whether a setting described by `words` (its category, name and what it is about) is one the owner is looking for. */
export type Match = (words: string) => boolean

/** The match with nothing typed: every setting. */
export const matchAll: Match = () => true

/** Matches a setting when every word typed is somewhere in its description, in any order and case. */
export function matcher(query: string): Match {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return matchAll
  return (words) => {
    const text = words.toLowerCase()
    return terms.every((t) => text.includes(t))
  }
}
