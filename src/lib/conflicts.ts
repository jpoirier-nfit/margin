/** The conflict flow for a move, copy or paste: which items would land on a name that exists, the
 *  owner's answer for each (Replace, Keep both, Skip, optionally for all the rest), and the backend
 *  actions that carry those answers out. Pure; the dialog supplies `ask`. */

import type { Conflict, FileAction } from './fileOps'
import { nameOf, parentOf } from './treeSelection'

/** The sources whose name is already taken in `destDir`. `existing` is the names there. An item already in
 *  `destDir` never asks: a move leaves it alone and a copy keeps both. macOS volumes ignore case by default,
 *  so names compare without case. */
export function findConflicts(sources: string[], destDir: string, existing: string[]): string[] {
  const taken = new Set(existing.map((n) => n.toLowerCase()))
  return sources.filter((s) => parentOf(s) !== destDir && taken.has(nameOf(s).toLowerCase()))
}

export interface AskResult {
  answer: Conflict | 'cancel'
  /** Use the same answer for the conflicts after this one. */
  all: boolean
}

/** Asks about one conflicting source; `remaining` counts the conflicts after it. */
export type Ask = (source: string, remaining: number) => Promise<AskResult>

/** The answer for every conflicting source, or null when the owner cancelled. */
export async function resolveConflicts(conflicts: string[], ask: Ask): Promise<Map<string, Conflict> | null> {
  const answers = new Map<string, Conflict>()
  let forAll: Conflict | null = null
  for (let i = 0; i < conflicts.length; i++) {
    const source = conflicts[i]
    if (forAll) {
      answers.set(source, forAll)
      continue
    }
    const { answer, all } = await ask(source, conflicts.length - i - 1)
    if (answer === 'cancel') return null
    answers.set(source, answer)
    if (all) forAll = answer
  }
  return answers
}

/** The action that moves or copies `sources` into `destDir` with the given answers: replaced items in a
 *  `replace` call, the rest in a `keep_both` call (an item that is not in conflict keeps both if a name
 *  appears meanwhile, so nothing is ever overwritten unasked), skipped items left out. Null when every
 *  item is skipped. */
export function transferAction(
  op: 'move' | 'copy',
  sources: string[],
  destDir: string,
  answers: Map<string, Conflict>,
): FileAction | null {
  const replace = sources.filter((s) => answers.get(s) === 'replace')
  const rest = sources.filter((s) => !answers.has(s) || answers.get(s) === 'keep_both')
  const actions: FileAction[] = []
  if (rest.length) actions.push({ op, sources: rest, destDir, conflict: 'keep_both' })
  if (replace.length) actions.push({ op, sources: replace, destDir, conflict: 'replace' })
  if (actions.length === 0) return null
  return actions.length === 1 ? actions[0] : { op: 'batch', actions }
}
