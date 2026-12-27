const ENDS = ['pointerup', 'pointercancel', 'blur']

/**
 * Keeps the browser from selecting text while a pressed pointer drags something, until it is let go anywhere, is
 * cancelled, or the window loses focus. `user-select: none` on the pressed element is not enough: WebKit still starts a
 * selection there and grows it over the text the pointer crosses. A selection made before the press stays.
 */
export function holdTextSelection(doc: Pick<Document, 'addEventListener' | 'removeEventListener' | 'defaultView'>) {
  const view = doc.defaultView
  if (!view) return
  const refuse = (e: Event) => e.preventDefault()
  const release = () => {
    doc.removeEventListener('selectstart', refuse)
    for (const t of ENDS) view.removeEventListener(t, release, true)
  }
  doc.addEventListener('selectstart', refuse)
  for (const t of ENDS) view.addEventListener(t, release, true)
}
