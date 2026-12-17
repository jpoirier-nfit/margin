import { ask } from '@tauri-apps/plugin-dialog'

/** Asks whether to go ahead although notes have edits that are not on disk. True means go ahead. */
export const confirmUnsaved = (message: string): Promise<boolean> =>
  ask(message, { title: 'Unsaved note', kind: 'warning', okLabel: 'Close anyway', cancelLabel: 'Keep open' })
