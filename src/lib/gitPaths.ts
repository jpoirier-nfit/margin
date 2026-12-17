/** Whether a batch of changed paths moved a ref, HEAD or the fetch record of `repo`, so its branch info is stale. */
export function touchesGitDirOf(repo: string, paths: string[]): boolean {
  const prefix = `${repo.endsWith('/') ? repo : `${repo}/`}.git/`
  return paths.some((p) => p.startsWith(prefix))
}
