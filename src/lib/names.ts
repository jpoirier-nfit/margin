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

/** The part of a name an inline rename selects: the base name of a file, without its extension, or a
 *  whole folder name. */
export function baseNameRange(name: string, isDir: boolean): [number, number] {
  const dot = name.lastIndexOf('.')
  return [0, isDir || dot <= 0 ? name.length : dot]
}
