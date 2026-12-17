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
  watchRoot: (root: string) => invoke<void>('watch_root', { root }),
  assetUrl: (path: string) => convertFileSrc(path),
}
