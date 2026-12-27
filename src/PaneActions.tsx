import { DockviewDefaultTab, type IDockviewHeaderActionsProps, type IDockviewPanelHeaderProps } from 'dockview-react'
import { useEffect, useState } from 'react'
import { dockGroup, floatPane, isAiSplit } from './lib/dock'
import { AiMark } from './AiPresence'
import { isCloseablePane, isSplitPane, isTreePane, isWebPane, orderTreePanes } from './lib/panes'
import { closeSplitByOwner } from './lib/reopenTab'
import { getSettings, useSettings } from './lib/settingsStore'
import { paneView, useApp } from './lib/store'
import { treePaneTitles } from './lib/treePanes'
import { closeWebPane, lockedBookmark } from './lib/webPanes'
import { confirmCloseLocked, LockMark } from './panes/WebPane'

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
  const [, force] = useState(0)
  const isTree = isTreePane(api.id)
  useEffect(() => {
    if (!isTree) return
    const redraw = () => force((n) => n + 1)
    const subs = [containerApi.onDidAddPanel(redraw), containerApi.onDidRemovePanel(redraw)]
    return () => subs.forEach((s) => s.dispose())
  }, [containerApi, isTree])
  const root = isTree ? paneView(app, api.id).root : undefined
  // Every files tab is titled from the roots of all of them, so equal titles can be told apart.
  const ids = isTree ? orderTreePanes(containerApi.panels.map((p) => p.id)) : []
  const title = isTree ? treePaneTitles(ids.map((id) => paneView(app, id).root), app.home)[ids.indexOf(api.id)] : undefined
  useEffect(() => {
    if (title !== undefined) api.setTitle(title)
  }, [api, title])
  const onDoubleClick = () => {
    if (api.location.type === 'floating') return dockGroup(containerApi, api.group)
    if (api.isMaximized()) api.exitMaximized()
    else api.maximize()
  }
  const { webBookmarks } = useSettings()
  const web = isWebPane(api.id)
  const locked = web && lockedBookmark(props.params, webBookmarks) !== null
  const closeWeb = () => void closeWebPane({ id: api.id, params: props.params, api }, getSettings().webBookmarks, confirmCloseLocked)
  const tab = (
    <DockviewDefaultTab
      {...props}
      onDoubleClick={onDoubleClick}
      title={root || undefined}
      hideClose={!isCloseablePane(api.id)}
      closeActionOverride={web ? closeWeb : isSplitPane(api.id) ? () => closeSplitByOwner(props.params, () => api.close()) : undefined}
    />
  )
  if (locked)
    return (
      <span className="pane-tab-ai" title="Locked: closing it asks first">
        <LockMark />
        {tab}
      </span>
    )
  if (!isAiSplit({ id: api.id, params: props.params })) return tab
  return (
    <span className="pane-tab-ai" title={`Opened by the AI\n${String(props.params?.path ?? '')}`}>
      <AiMark />
      {tab}
    </span>
  )
}
