/** True when focus is inside a web pane's frame: the page has the keys, so Margin's menu commands leave them alone. */
export const isWebContent = (t: Element | null) => t instanceof HTMLElement && t.closest('[data-web-pane]') !== null

/** True when a key event comes from a field the user is typing in. */
export const isTextEntry = (t: EventTarget | null) =>
  t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)

/** True when a key event comes from a control that Space itself works, such as a focused button. */
export const isControl = (t: EventTarget | null) => t instanceof HTMLElement && t.closest('button, summary, audio, video') !== null

export interface KeyBind {
  key: string
  shift: boolean
  /** As the shortcuts list shows it. */
  label: string
}

/** The keys a Keybinds setting could change: handlers and the shortcuts list read them only from here. */
export const KEYBINDS = {
  clearMarks: { key: ' ', shift: false, label: 'Space' },
  quickLook: { key: ' ', shift: true, label: 'Shift-Space' },
} satisfies Record<string, KeyBind>

/** Whether `e` is a first press of `bind`, with no other modifier. */
export const isBind = (e: KeyboardEvent, bind: KeyBind) =>
  e.key === bind.key && e.shiftKey === bind.shift && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat
