import { Fragment } from 'react'
import { previewPathParts } from '../lib/previewPath'
import { revealInTree } from '../lib/store'

/** The path above the preview. Each folder at or below the files pane's root, and the file, is a link that shows it
 *  in the tree; the folders above the root are plain text. */
export function PreviewPath({ path, root }: { path: string; root: string | null }) {
  return (
    <span className="dim ellipsis preview-path" title={path}>
      {previewPathParts(path, root).map((p) => (
        <Fragment key={p.path}>
          /
          {p.link
            ? (
                <button type="button" className="path-part" title={`Show ${p.dir ? 'this folder' : 'this file'} in the tree`} onClick={() => revealInTree(p.path, p.dir)}>
                  {p.label}
                </button>
              )
            : p.label}
        </Fragment>
      ))}
    </span>
  )
}
