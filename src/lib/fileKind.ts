export type FileKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'markdown'
  | 'csv'
  | 'json'
  | 'text'
  | 'other'

const BY_EXT: Record<string, FileKind> = {}
const add = (kind: FileKind, exts: string) =>
  exts.split(' ').forEach((e) => (BY_EXT[e] = kind))

add('image', 'png jpg jpeg gif webp avif bmp ico svg heic tif tiff')
add('video', 'mp4 mov m4v webm ogv')
add('audio', 'mp3 wav m4a aac flac ogg opus')
add('pdf', 'pdf')
add('markdown', 'md markdown mdx')
add('csv', 'csv tsv')
add('json', 'json jsonc json5 ipynb')
add(
  'text',
  'txt log ts tsx js jsx mjs cjs rs go py rb sh zsh bash fish toml yaml yml ini cfg conf env ' +
    'tf tfvars hcl html htm css scss xml sql java kt swift c h cpp hpp cs php lua r dockerfile ' +
    'makefile lock gitignore diff patch',
)

export function extOf(path: string): string {
  const base = path.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : base.toLowerCase()
}

/**
 * True when a `read_hex` dump starts with the PDF signature `%PDF-`: the preview frames such a file and shows any
 * other `.pdf` as text. The PDF frame's scheme checks the bytes it sends again (`preview.rs`).
 */
export const isPdfDump = (hexDump: string) => hexDump.startsWith('00000000  25 50 44 46 2d')

/** Notes are the only files Margin edits. The backend enforces the same list. */
export function isNote(path: string): boolean {
  return ['md', 'markdown', 'txt'].includes(typeLabel(path.split('/').pop() ?? ''))
}

/** The text after the last dot, or empty when the name has no extension (dotfiles included). */
export function typeLabel(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** `other` means: sniff the bytes and fall back to text, hex or a metadata card. */
export function kindOf(path: string): FileKind {
  return BY_EXT[extOf(path).replace(/^\./, '')] ?? 'other'
}

/** An SVG: a picture that stays sharp at any size. */
export const isVector = (path: string) => extOf(path) === 'svg'

export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === delimiter) {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n
  let u = -1
  do {
    v /= 1024
    u++
  } while (v >= 1024 && u < units.length - 1)
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[u]}`
}

export function timeAgo(mtimeSecs: number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - mtimeSecs))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

/** Highlighted markup is several times the size of the text, so large files are shown as plain text. */
export const HIGHLIGHT_MAX_CHARS = 256 * 1024

export const canHighlight = (chars: number): boolean => chars <= HIGHLIGHT_MAX_CHARS

/** Media and PDF files, SVG aside: git may print their bytes as text, but there is no text diff to show. */
export const hasNoTextDiff = (path: string): boolean =>
  ['image', 'video', 'audio', 'pdf'].includes(kindOf(path)) && extOf(path) !== 'svg'

/** The text a code view shows for a file: whole JSON pretty-printed, anything else as it is. `fileLines` says whether
 *  that text is the file's own, so its line numbers are the file's. */
export function displayedText(kind: FileKind, content: string, truncated: boolean): { text: string; fileLines: boolean } {
  if (kind !== 'json' || truncated) return { text: content, fileLines: true }
  let text = content
  try {
    text = JSON.stringify(JSON.parse(content), null, 2)
  } catch {
    // Not valid JSON: shown as it is.
  }
  return { text, fileLines: text === content }
}
