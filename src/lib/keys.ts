/** True when focus is inside a web pane's frame: the page has the keys, so Margin's menu commands leave them alone. */
export const isWebContent = (t: Element | null) => t instanceof HTMLElement && t.closest('[data-web-pane]') !== null

/** True when a key event comes from a field the user is typing in. */
export const isTextEntry = (t: EventTarget | null) =>
  t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)

/** True when a key event comes from a control that Space itself works, such as a focused button. */
export const isControl = (t: EventTarget | null) => t instanceof HTMLElement && t.closest('button, summary, audio, video') !== null

/** A key the owner can change (Settings, Keybinds). A letter is in lower case; a modifier that is not held is left out. */
export interface KeyBind {
  key: string
  shift?: true
  meta?: true
  ctrl?: true
  alt?: true
}

export const BIND_NAMES = { clearMarks: 'Clear change marks', quickLook: 'Quick Look' }
export type BindId = keyof typeof BIND_NAMES
export type Keybinds = Record<BindId, KeyBind>
export const BIND_IDS = Object.keys(BIND_NAMES) as BindId[]

/** The current ones are in the settings (`getSettings().keybinds`): handlers and the shortcuts list read them there. */
export const DEFAULT_KEYBINDS: Keybinds = { clearMarks: { key: ' ' }, quickLook: { key: ' ', shift: true } }

type Press = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>

const NOT_A_KEY = ['Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Fn', 'Dead', 'Process', 'Unidentified']
const plain = (key: string) => (key.length === 1 ? key.toLowerCase() : key)

/** The key a press stands for, or null for a modifier alone and for a press that names no key. */
export const bindOf = (e: Press): KeyBind | null =>
  NOT_A_KEY.includes(e.key)
    ? null
    : { key: plain(e.key), ...(e.shiftKey && { shift: true }), ...(e.metaKey && { meta: true }), ...(e.ctrlKey && { ctrl: true }), ...(e.altKey && { alt: true }) }

const sameBind = (a: KeyBind, b: KeyBind) =>
  a.key === b.key && !a.shift === !b.shift && !a.meta === !b.meta && !a.ctrl === !b.ctrl && !a.alt === !b.alt

/** Whether `e` is a first press of `bind`, with no other modifier. */
export function isBind(e: KeyboardEvent, bind: KeyBind): boolean {
  const pressed = e.repeat ? null : bindOf(e)
  return pressed !== null && sameBind(pressed, bind)
}

const KEY_NAMES: Record<string, string> = { ' ': 'Space', Escape: 'Esc', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' }

/** As Settings and the shortcuts list show it: "Cmd-Shift-T". */
export const bindLabel = (b: KeyBind) =>
  [b.ctrl && 'Ctrl', b.alt && 'Option', b.meta && 'Cmd', b.shift && 'Shift', KEY_NAMES[b.key] ?? (b.key.length === 1 ? b.key.toUpperCase() : b.key)]
    .filter(Boolean)
    .join('-')

/** What each fixed key does, by its label. A new shortcut in Margin belongs here too. */
const TAKEN: Record<string, string> = Object.fromEntries(
  (
    [
      ['closing what is open', 'Esc'],
      ['renaming in the tree', 'Enter', 'F2'],
      ['moving to the Trash', 'Delete', 'Cmd-Backspace', 'Cmd-Shift-Backspace'],
      ['moving between controls', 'Tab', 'Shift-Tab'],
      ['scrolling and menus', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown'],
      ['the next change in a diff', 'N'],
      ['the previous change in a diff', 'P'],
      ['the pinned files', ...Array.from({ length: 9 }, (_, i) => `Cmd-${i + 1}`)],
      ['text size and zoom', 'Cmd-0', 'Cmd-=', 'Cmd-+', 'Cmd-Shift-+', 'Cmd--', 'Cmd-Shift-_'],
      ['closing a tab or pane', 'Cmd-W'],
      ['reopening a closed tab', 'Cmd-Shift-T'],
      ['a new Files view', 'Cmd-T'],
      ['opening a folder', 'Cmd-O'],
      ['going back', 'Cmd-['],
      ['going forward', 'Cmd-]'],
      ['the folder above', 'Cmd-Up'],
      ['find in the preview', 'Cmd-F'],
      ['searching files', 'Cmd-Shift-F', 'Cmd-K'],
      ['saving a note', 'Cmd-S'],
      ['selecting all', 'Cmd-A', 'Ctrl-A'],
      ['cut, copy and paste', 'Cmd-X', 'Cmd-C', 'Cmd-V'],
      ['undo and redo', 'Cmd-Z', 'Cmd-Shift-Z'],
      ['quitting Margin', 'Cmd-Q'],
      ['hiding Margin', 'Cmd-H'],
      ['minimizing the window', 'Cmd-M'],
      ['macOS', 'Cmd-Space', 'Cmd-Tab'],
    ] as [string, ...string[]][]
  ).flatMap(([what, ...labels]) => labels.map((l) => [l, what])),
)

/** The line that refuses `bind` for `id` because something else has it, or null when it is free. */
export function refuseBind(id: BindId, bind: KeyBind, binds: Keybinds): string | null {
  const label = bindLabel(bind)
  const other = BIND_IDS.find((o) => o !== id && sameBind(binds[o], bind))
  const what = other ? BIND_NAMES[other] : TAKEN[label]
  return what ? `${label} is taken by ${what}.` : null
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Reads saved keys. One that is not a key, or is taken by a fixed one, takes its default; two that clash both do. */
export function parseKeybinds(saved: unknown): Keybinds {
  const s = isRecord(saved) ? saved : {}
  const one = (id: BindId): KeyBind => {
    const b = s[id]
    if (!isRecord(b) || typeof b.key !== 'string' || !b.key || b.key.length > 20) return DEFAULT_KEYBINDS[id]
    const bind = bindOf({ key: b.key, shiftKey: b.shift === true, metaKey: b.meta === true, ctrlKey: b.ctrl === true, altKey: b.alt === true })
    return bind && !TAKEN[bindLabel(bind)] ? bind : DEFAULT_KEYBINDS[id]
  }
  const binds = { clearMarks: one('clearMarks'), quickLook: one('quickLook') }
  return sameBind(binds.clearMarks, binds.quickLook) ? DEFAULT_KEYBINDS : binds
}
