/**
 * Wraps an async job so at most one run is in flight. Calls made while it runs collapse into one
 * more run that starts when the current one ends, so a burst of triggers costs two runs, not N.
 */
export function singleFlight(job: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let again = false
  const run = async () => {
    do {
      again = false
      try {
        await job()
      } catch {
        // the job reports its own errors; a failed run must not block the next one
      }
    } while (again)
    running = null
  }
  return () => {
    if (running) {
      again = true
      return running
    }
    running = run()
    return running
  }
}
