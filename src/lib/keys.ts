/** True when focus is inside a web pane's frame: the page has the keys, so Margin's menu commands leave them alone. */
export const isWebContent = (t: Element | null) => t instanceof HTMLElement && t.closest('[data-web-pane]') !== null

/** True when a key event comes from a field the user is typing in. */
export const isTextEntry = (t: EventTarget | null) =>
  t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)
