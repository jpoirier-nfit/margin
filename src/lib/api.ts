import { invoke, convertFileSrc } from '@tauri-apps/api/core'

export interface Entry {
  name: string
  path: string
  is_dir: boolean
  size: number
  mtime: number
  git: 'new' | 'modified' | 'deleted' | null
}

export interface TextFile {
  content: string
  truncated: boolean
  size: number
  binary: boolean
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
  canonicalize: (path: string) => invoke<string>('canonicalize_path', { path }),
  stat: (path: string) => invoke<Entry>('stat_path', { path }),
  listDir: (path: string, respectIgnore: boolean) =>
    invoke<Entry[]>('list_dir', { path, respectIgnore }),
  recentFiles: (root: string, limit: number, respectIgnore: boolean) =>
    invoke<Entry[]>('recent_files', { root, limit, respectIgnore }),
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
  searchNames: (root: string, query: string, limit: number, respectIgnore: boolean) =>
    invoke<NameHit[]>('search_names', { root, query, limit, respectIgnore }),
  searchContents: (
    root: string, query: string, regex: boolean, caseSensitive: boolean, limit: number, respectIgnore: boolean,
  ) => invoke<ContentHit[]>('search_contents', { root, query, regex, caseSensitive, limit, respectIgnore }),
  assetUrl: (path: string) => convertFileSrc(path),
}
