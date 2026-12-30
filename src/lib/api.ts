import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import { runBatch, type Conflict, type FileAction, type OpRecord } from './fileOps'
import type { FileOpsSettings } from './settings'
import type { GitAuthWire, RouteId } from './gitAuthModel'
import type { ReleaseCheck } from './releaseUpdate'

export interface Entry {
  name: string
  path: string
  is_dir: boolean
  size: number
  mtime: number
  git: 'new' | 'modified' | 'deleted' | null
  /** Matches a hide-system-files pattern; set in the tree and in a revealed list. */
  hidden: boolean
}

export interface Recent {
  files: Entry[]
  /** Files inside the window that the hide filter matched. */
  hidden: number
}

export interface TextFile {
  content: string
  truncated: boolean
  size: number
  binary: boolean
  /** Not valid UTF-8: `content` has replacement characters in it. */
  lossy: boolean
  /** Modification time when read, in milliseconds since the Unix epoch; 0 when unknown. */
  mtime_ms: number
}

export interface NameHit {
  path: string
  name: string
  rel_path: string
  is_dir: boolean
  score: number
}

export interface ContentHit {
  path: string
  rel_path: string
  /** 1-based */
  line: number
  /** UTF-8 byte offsets of the match within `snippet` */
  col_start: number
  col_end: number
  snippet: string
}

export interface UpdateStatus {
  state: 'building' | 'restarting' | 'failed' | 'ok'
  rev: string
  message: string
  time: number
}

export const api = {
  updateStatus: () => invoke<UpdateStatus | null>('update_status'),
  checkForUpdate: () => invoke<void>('check_for_update'),
  /** 'local' follows a local checkout's main; 'release' updates from published GitHub releases. */
  updateMode: () => invoke<'local' | 'release' | null>('update_mode'),
  checkRelease: () => invoke<ReleaseCheck>('check_release'),
  /** Installs the confirmed release `tag`; the backend fetches and checks it again, so no URL is sent. */
  installRelease: (tag: string) => invoke<string>('install_release', { tag }),
  relaunchAfterUpdate: () => invoke<void>('relaunch_after_update'),
  canonicalize: (path: string) => invoke<string>('canonicalize_path', { path }),
  /** Whether a server listens at a web pane's address; the backend refuses an address `checkWebUrl` would refuse. */
  webPaneProbe: (url: string) => invoke<boolean>('web_pane_probe', { url }),
  /** Watches for right-button drags over this web pane's page (`web-pane-gesture`); null stops. */
  webPaneGestures: (pane: string | null) => invoke<void>('web_pane_gestures', { pane }),
  /** Asks for no more `swipe-touch` events of this touch: it is a plain scroll. */
  swipeDrop: (touch: number) => invoke<void>('swipe_drop', { touch }),
  /** The home folder, canonical; null when the backend cannot tell. */
  homeDir: () => invoke<string | null>('home_dir'),
  stat: (path: string) => invoke<Entry>('stat_path', { path }),
  listDir: (path: string, respectIgnore: boolean) =>
    invoke<Entry[]>('list_dir', { path, respectIgnore }),
  /** `since` is an epoch-seconds cutoff on mtime; 0 means every file. */
  recentFiles: (root: string, limit: number, respectIgnore: boolean, since = 0, revealHidden = false) =>
    invoke<Recent>('recent_files', { root, limit, respectIgnore, since, revealHidden }),
  setHiddenPatterns: (spec: { categories: string[]; custom: string[] }) =>
    invoke<void>('set_hidden_patterns', { spec }),
  gitStatus: (root: string) => invoke<Record<string, string>>('git_status', { root }),
  readText: (path: string, maxBytes: number) =>
    invoke<TextFile>('read_text', { path, maxBytes }),
  readHex: (path: string, maxBytes: number) => invoke<string>('read_hex', { path, maxBytes }),
  createFolder: (root: string, parent: string, name: string) =>
    invoke<string>('create_folder', { root, parent, name }),
  createNote: (root: string, parent: string, name: string) =>
    invoke<string>('create_note', { root, parent, name }),
  saveNote: (root: string, path: string, content: string, expectedMtime: number | null, force: boolean) =>
    invoke<number>('save_note', { root, path, content, expectedMtime, force }),
  watchRoot: (root: string) => invoke<void>('watch_root', { root }),
  /** Records a files pane's root as open; file operations and note edits run only in an open root. */
  registerRoot: (root: string) => invoke<void>('register_root', { root }),
  gitInfo: (root: string) => invoke<GitInfo>('git_info', { root }),
  /** The repository holding `path`, found by walking up; null when there is none. */
  gitRepoRoot: (path: string) => invoke<string | null>('git_repo_root', { path }),
  /** Repositories below `root`, bounded; rejects when a newer lookup cancels it. */
  gitReposUnder: (root: string) => invoke<RepoScan>('git_repos_under', { root }),
  gitCancelRepoScan: () => invoke<void>('git_cancel_repo_scan'),
  /** Changes when HEAD, a ref, the index or the last fetch changes; starts no git process. */
  gitFingerprint: (repo: string) => invoke<string>('git_fingerprint', { repo }),
  gitCompare: (root: string, base: string, compare: string | null, sinceFork: boolean) =>
    invoke<Compare>('git_compare', { root, base, compare, sinceFork }),
  gitFileDiff: (root: string, baseSha: string, compare: string | null, path: string, oldPath: string | null) =>
    invoke<string>('git_file_diff', { root, baseSha, compare, path, oldPath }),
  /** `signIn` is sent when a login retry is wanted. Rejects with a `SyncFailure` (see `syncFailure.ts`). */
  gitFetch: (root: string, signIn: GitAuthWire | null = null) => invoke<void>('git_fetch', { root, signIn }),
  /** Runs one sign-in route against the repository's host without fetching; never returns a token. */
  gitAuthTest: (root: string, route: RouteId, config: GitAuthWire) =>
    invoke<{ ok: boolean; detail: string }>('git_auth_test', { root, route, config }),
  searchNames: (root: string, query: string, limit: number, respectIgnore: boolean) =>
    invoke<NameHit[]>('search_names', { root, query, limit, respectIgnore }),
  searchContents: (
    root: string, query: string, regex: boolean, caseSensitive: boolean, limit: number, respectIgnore: boolean,
  ) => invoke<ContentHit[]>('search_contents', { root, query, regex, caseSensitive, limit, respectIgnore }),
  /** The asset protocol serves only files passed to `allowMedia` first, named by the canonical path it returns
   *  (see `preview.rs`). */
  assetUrl: (path: string) => convertFileSrc(path),
  allowMedia: (path: string) => invoke<string>('allow_media', { path }),
  /** The preview's PDF frame address (`margin-pdf:`); it answers only files passed to `allowPdf` first, named by the
   *  canonical path it returns. */
  pdfUrl: (path: string) => convertFileSrc(path, 'margin-pdf'),
  allowPdf: (path: string) => invoke<string>('allow_pdf', { path }),
  fileMove: (root: string, sources: string[], destDir: string, conflict: Conflict, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_move', { root, sources, destDir, conflict, flags }),
  fileCopy: (root: string, sources: string[], destDir: string, conflict: Conflict, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_copy', { root, sources, destDir, conflict, flags }),
  fileDuplicate: (root: string, path: string, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_duplicate', { root, path, flags }),
  fileRename: (root: string, path: string, newName: string, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_rename', { root, path, newName, flags }),
  fileCreateFolder: (root: string, parent: string, name: string, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_create_folder', { root, parent, name, flags }),
  fileCreateFile: (root: string, parent: string, name: string, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_create_file', { root, parent, name, flags }),
  fileTrash: (root: string, paths: string[], flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_trash', { root, paths, flags }),
  /** Rejects with `DESTINATION_EXISTS` when the spot is taken and `conflict` is null. */
  fileRestore: (root: string, trashed: string, original: string, conflict: Conflict | null, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_restore', { root, trashed, original, conflict, flags }),
  fileMoveExact: (root: string, from: string, to: string, flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_move_exact', { root, from, to, flags }),
  fileTrashForUndo: (root: string, paths: string[], flags: FileOpsSettings) =>
    invoke<OpRecord>('file_ops_trash_for_undo', { root, paths, flags }),
}

/** Runs one file action; `UndoStack` takes `(a, root) => runFileAction(root, a, flags)`. */
export function runFileAction(root: string, a: FileAction, flags: FileOpsSettings): Promise<OpRecord> {
  switch (a.op) {
    case 'move': return api.fileMove(root, a.sources, a.destDir, a.conflict, flags)
    case 'copy': return api.fileCopy(root, a.sources, a.destDir, a.conflict, flags)
    case 'duplicate': return api.fileDuplicate(root, a.path, flags)
    case 'rename': return api.fileRename(root, a.path, a.newName, flags)
    case 'createFolder': return api.fileCreateFolder(root, a.parent, a.name, flags)
    case 'createFile': return api.fileCreateFile(root, a.parent, a.name, { ...flags, newFileAnyType: flags.newFileAnyType && !!a.anyType })
    case 'trash': return api.fileTrash(root, a.paths, flags)
    case 'restore': return api.fileRestore(root, a.trashed, a.original, a.conflict ?? null, flags)
    case 'moveExact': return api.fileMoveExact(root, a.from, a.to, flags)
    case 'trashForUndo': return api.fileTrashForUndo(root, a.paths, flags)
    case 'batch': return runBatch((x) => runFileAction(root, x, flags), a.actions)
  }
}

export interface RepoRef {
  path: string
  name: string
}

export interface RepoScan {
  repos: RepoRef[]
  /** The walk hit a depth, count or folder limit before it finished. */
  truncated: boolean
}

export interface BranchInfo {
  name: string
  remote: boolean
  current: boolean
  upstream: string | null
  ahead: number
  behind: number
  gone: boolean
  sha: string
  date: number
  subject: string
}

export interface GitInfo {
  is_repo: boolean
  head_sha: string
  head_label: string
  current: string | null
  default_branch: string | null
  branches: BranchInfo[]
  tags: string[]
  remotes: string[]
  /** Fetch URL per remote, credentials already redacted by the backend. */
  remote_urls: { name: string; url: string }[]
  /** Seconds since the Unix epoch. */
  last_fetch: number | null
}

export interface ChangedFile {
  /** Relative to the root. */
  path: string
  old_path: string | null
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  added: number | null
  deleted: number | null
  binary: boolean
}

export interface Compare {
  base_sha: string
  /** null means the working tree. */
  compare_sha: string | null
  files: ChangedFile[]
  /** Changed files the hide filter held back; not counted in `added` and `deleted`. */
  hidden_files: ChangedFile[]
  added: number
  deleted: number
}
