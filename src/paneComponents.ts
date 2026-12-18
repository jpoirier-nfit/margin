import type { IDockviewPanelProps } from 'dockview-react'
import { SPLIT_PANE, WEB_PANE } from './lib/panes'
import { ChangesPane } from './panes/ChangesPane'
import { GitPane } from './panes/GitPane'
import { RecentPane } from './panes/RecentPane'
import { SplitPane } from './panes/SplitPane'
import { TreePane } from './panes/TreePane'
import { ViewerPane } from './panes/ViewerPane'
import { WebPane } from './panes/WebPane'

/** The panes the View menu lists, by id. */
export const PANES = {
  tree: TreePane,
  viewer: ViewerPane,
  recent: RecentPane,
  git: GitPane,
  changes: ChangesPane,
} as const

/** Every dockview component: the listed panes, split panes and web panes. */
export const components = { ...PANES, [SPLIT_PANE]: SplitPane, [WEB_PANE]: WebPane } as unknown as Record<string, React.FunctionComponent<IDockviewPanelProps>>
