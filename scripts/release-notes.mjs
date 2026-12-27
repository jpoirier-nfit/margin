// Prints a release's notes as Markdown: node scripts/release-notes.mjs vX.Y.Z
// "Added" (feat) and "Fixed" (fix) in plain words, then every pull request since the last release tag.
// Reads only the local git history: a merged pull request's title is the first line of its merge commit's body.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const INSTALL =
  'Download the .dmg, open it, and drag Margin to Applications. See the README for first-launch steps.'

const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/
const TYPED = /^([a-z]+)(?:\([^)]*\))?!?:\s*/
// What cut-release.yml commits when main moved on during a release; its second parent is the newer main.
const JOIN = /^chore: join release v\S+ with main$/

const compare = (a, b) => {
  const [x, y] = [a, b].map((tag) => VERSION.exec(tag).slice(1).map(Number))
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/** The highest release tag below tag, from `git tag` output, or undefined for the first release. */
export function previousTag(tags, tag) {
  return tags.split('\n').filter((t) => VERSION.test(t) && compare(t, tag) < 0).sort(compare).at(-1)
}

/** The commits made on main itself, newest first: first parents, and both parents of a join commit. */
function mainline(commits) {
  const byHash = new Map(commits.map((c) => [c.hash, c]))
  const found = []
  const todo = commits.slice(0, 1).map((c) => c.hash)
  while (todo.length) {
    const hash = todo.shift()
    const commit = byHash.get(hash)
    if (!commit) continue
    byHash.delete(hash)
    found.push(commit)
    todo.push(...(JOIN.test(commit.subject) ? commit.parents : commit.parents.slice(0, 1)))
  }
  return found
}

/** A commit on main as a change: its pull request number if it has one, its type and its title. */
function toChange({ subject, body }) {
  const merge = /^Merge pull request #(\d+) from [^/]+\/(.+)$/.exec(subject)
  const squash = /^(.*) \(#(\d+)\)$/.exec(subject)
  const title = merge ? body.trim().split('\n')[0] || merge[2] : squash ? squash[1] : subject
  const type = TYPED.exec(title)?.[1] ?? /^(feat|fix)\//.exec(merge?.[2] ?? '')?.[1]
  const number = merge?.[1] ?? squash?.[2]
  return { number: number && Number(number), type, title }
}

// A title is shown as text: it mentions nobody and holds no HTML.
const safe = (text) => text.replace(/</g, '\\<').replace(/@(?=\w)/g, '@\u200b')

/** A title without its type or "(replaces #N)", starting with a capital unless it starts with a code name. */
function plain(title) {
  const text = title.replace(TYPED, '').replace(/\s*\(replaces #\d+\)$/, '')
  return /^\w*_/.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1)
}

export function releaseNotes(changes) {
  const reverted = new Set(changes.map((c) => /^Revert "(.*)"$/.exec(c.title)?.[1]))
  const ofType = (type) => changes.filter((c) => c.type === type && !reverted.has(c.title)).map((c) => plain(c.title))
  const section = (heading, lines) =>
    lines.length ? [`## ${heading}\n\n${lines.map((line) => `- ${safe(line)}`).join('\n')}`] : []
  const lists = [...section('Added', ofType('feat')), ...section('Fixed', ofType('fix'))]
  const pulls = changes.filter((c) => c.number).map((c) => `#${c.number} ${c.title}`)
  return [
    ...(lists.length ? lists : ['No added features or fixes in this release.']),
    ...section('Pull requests', pulls),
    INSTALL,
  ].join('\n\n') + '\n'
}

/** The notes for tag. git runs git with the given arguments and returns what it prints. */
export function notesFor(tag, git) {
  if (!VERSION.test(tag)) throw new Error(`${tag} is not vX.Y.Z`)
  const last = previousTag(git('tag', '--list', 'v*', '--merged', tag), tag)
  const log = git('log', '--topo-order', '--format=%H%x1f%P%x1f%s%x1f%b%x1e', last ? `${last}..${tag}` : tag)
  const commits = log.split('\x1e').map((r) => r.trimStart()).filter(Boolean).map((r) => {
    const [hash, parents, subject, body] = r.split('\x1f')
    return { hash, parents: parents.split(' '), subject, body }
  })
  return releaseNotes(mainline(commits).map(toChange))
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  process.stdout.write(notesFor(process.argv[2] ?? '', git))
}
