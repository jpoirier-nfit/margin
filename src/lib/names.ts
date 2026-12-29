/** Name rules for new and renamed items. They match `validate_name` in `notes_ops.rs`, so the tree can
 *  show the backend's message before it is asked. */

const MAX_NAME_BYTES = 200

/** The backend's message for a bad name, or null when the name is fine. */
export function nameError(raw: string): string | null {
  const name = raw.trim()
  if (!name) return 'Give it a name.'
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return 'That name is too long.'
  if (/[/\\\0:]/.test(name)) return "Names can't contain / \\ or :"
  if (name.startsWith('.')) return "Names can't start with a dot."
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return "Names can't contain control characters such as a line break."
  return null
}

const TAIL_CHARS = 9
const WHOLE_CHARS = 16

/** A name as the part that may be cut and the end that always shows; the end is empty for a short name. */
export function splitMiddle(name: string): [string, string] {
  const chars = Array.from(name)
  if (chars.length <= WHOLE_CHARS) return [name, '']
  return [chars.slice(0, -TAIL_CHARS).join(''), chars.slice(-TAIL_CHARS).join('')]
}

/** The part of a name an inline rename selects: the base name of a file, without its extension, or a
 *  whole folder name. */
export function baseNameRange(name: string, isDir: boolean): [number, number] {
  const dot = name.lastIndexOf('.')
  return [0, isDir || dot <= 0 ? name.length : dot]
}
