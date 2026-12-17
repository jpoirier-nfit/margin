/** The slice of a fixed-height list that has to be in the DOM for a scroll position. */
export function visibleRange(
  scrollTop: number,
  viewHeight: number,
  rowHeight: number,
  total: number,
  overscan = 12,
): { start: number; end: number } {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
  const count = Math.ceil(viewHeight / rowHeight)
  return {
    start: Math.max(0, Math.min(total, first - overscan)),
    end: Math.min(total, first + count + overscan),
  }
}
