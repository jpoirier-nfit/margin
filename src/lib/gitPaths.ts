/** Whether a batch of changed paths moved a ref, HEAD or the fetch record, so branch info is stale. */
export function touchesGitDir(paths: string[]): boolean {
  return paths.some((p) => p.includes('/.git/'))
}
