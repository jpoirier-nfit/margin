import { DockviewDefaultTab, type IDockviewHeaderActionsProps, type IDockviewPanelHeaderProps } from 'dockview-react'
import { useEffect, useState } from 'react'
import { dockGroup, floatPane } from './lib/dock'
import { AiMark } from './AiPresence'
import { isCloseablePane, isSplitPane, isTreePane } from './lib/panes'
import { paneView, useApp } from './lib/store'
import { treePaneTitle } from './lib/treePanes'

/** Header buttons of every pane group: float or dock, and maximize or restore. */
export function PaneActions({ api, containerApi, group, activePanel }: IDockviewHeaderActionsProps) {
  const [, force] = useState(0)
  useEffect(() => {
    const redraw = () => force((n) => n + 1)
    const subs = [api.onDidLocationChange(redraw), containerApi.onDidMaximizedGroupChange(redraw)]
    return () => subs.forEach((s) => s.dispose())
  }, [api, containerApi])

  const floating = api.location.type === 'floating'
  const maximized = containerApi.hasMaximizedGroup()
  return (
    <div className="pane-actions">
      {floating ? (
        <button type="button" title="Dock: put this pane back in its place" aria-label="Dock" onClick={() => dockGroup(containerApi, group)}>{'\u2913'}</button>
      ) : (
        <>
          <button
            type="button"
            title={maximized ? 'Restore the layout' : 'Maximize: fill the window with this pane (double-click its tab)'}
            aria-label={maximized ? 'Restore' : 'Maximize'}
            onClick={() => (maximized ? containerApi.exitMaximizedGroup() : activePanel && containerApi.maximizeGroup(activePanel))}
          >
            {maximized ? '\u2921' : '\u2922'}
          </button>
          {!maximized && activePanel && (
            <button type="button" title="Float: move this pane over the window" aria-label="Float" onClick={() => floatPane(containerApi, activePanel)}>{'\u29C9'}</button>
          )}
        </>
      )}
    </div>
  )
}

/** The default tab; double-clicking it maximizes the pane, or docks it when floating. */
export function PaneTab(props: IDockviewPanelHeaderProps) {
  const { api, containerApi } = props
  const app = useApp()
  const root = isTreePane(api.id) ? paneView(app, api.id).root : undefined
  const title = root === undefined ? undefined : treePaneTitle(root)
  useEffect(() => {
    if (title !== undefined) api.setTitle(title)
  }, [api, title])
  const onDoubleClick = () => {
    if (api.location.type === 'floating') return dockGroup(containerApi, api.group)
    if (api.isMaximized()) api.exitMaximized()
    else api.maximize()
  }
  const tab = <DockviewDefaultTab {...props} onDoubleClick={onDoubleClick} title={root || undefined} hideClose={!isCloseablePane(api.id)} />
  if (!isSplitPane(api.id)) return tab
  return (
    <span className="pane-tab-ai" title={`Opened by the AI\n${String(props.params?.path ?? '')}`}>
      <AiMark />
      {tab}
    </span>
  )
}
