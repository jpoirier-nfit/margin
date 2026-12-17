export interface PaneStatus<Id extends string = string> {
  id: Id
  open: boolean
}

/** Every known pane in order, marked open when the dock currently holds it. */
export const paneStatuses = <Id extends string>(all: readonly Id[], openIds: readonly string[]): PaneStatus<Id>[] =>
  all.map((id) => ({ id, open: openIds.includes(id) }))
