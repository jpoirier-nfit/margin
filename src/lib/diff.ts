export type DiffKind = 'ctx' | 'add' | 'del'

export interface DiffLine {
  kind: DiffKind
  text: string
  oldNo: number | null
  newNo: number | null
}

export interface Hunk {
  header: string
  lines: DiffLine[]
}

export interface ParsedDiff {
  hunks: Hunk[]
  binary: boolean
}

export interface SideRow {
  left: DiffLine | null
  right: DiffLine | null
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

export function parseUnifiedDiff(text: string): ParsedDiff {
  const hunks: Hunk[] = []
  let binary = false
  let cur: Hunk | null = null
  let oldNo = 0
  let newNo = 0
  const rows = text.split('\n')
  if (rows[rows.length - 1] === '') rows.pop()
  for (const row of rows) {
    const m = HUNK.exec(row)
    if (m) {
      cur = { header: row, lines: [] }
      hunks.push(cur)
      oldNo = Number(m[1])
      newNo = Number(m[2])
      continue
    }
    if (!cur) {
      if (row.startsWith('Binary files ') || row.startsWith('GIT binary patch')) binary = true
      continue
    }
    const mark = row[0]
    if (mark === '+') cur.lines.push({ kind: 'add', text: row.slice(1), oldNo: null, newNo: newNo++ })
    else if (mark === '-') cur.lines.push({ kind: 'del', text: row.slice(1), oldNo: oldNo++, newNo: null })
    else if (mark === '\\') continue
    else cur.lines.push({ kind: 'ctx', text: row.slice(1), oldNo: oldNo++, newNo: newNo++ })
  }
  return { hunks, binary }
}

/** Pairs each run of removed lines with the added lines that follow it. */
export function toSideBySide(hunk: Hunk): SideRow[] {
  const out: SideRow[] = []
  const lines = hunk.lines
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.kind === 'ctx') {
      out.push({ left: line, right: line })
      i++
      continue
    }
    const dels: DiffLine[] = []
    const adds: DiffLine[] = []
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++])
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++])
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      out.push({ left: dels[k] ?? null, right: adds[k] ?? null })
    }
  }
  return out
}
