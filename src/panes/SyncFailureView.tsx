import { hintParts, isAlarming, type SyncFailure } from '../lib/syncFailure'

/** A failed sync, explained: the calm sentence, what to do, the redacted git text on demand, and Try again. */
export function SyncFailureView({ failure, retrying, onRetry }: {
  failure: SyncFailure
  retrying: boolean
  onRetry: () => void
}) {
  return (
    <div className={isAlarming(failure.kind) ? 'error-text sync-failure' : 'sync-failure sync-failure-calm'}>
      <div>{failure.message}</div>
      {failure.hint && (
        <div className="sync-hint">
          {hintParts(failure.hint).map((p, i) =>
            p.code ? (
              <span key={i} className="sync-cmd">
                <code>{p.text}</code>
                <button onClick={() => void navigator.clipboard.writeText(p.text)}>Copy</button>
              </span>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )}
        </div>
      )}
      <div className="sync-failure-actions">
        <button onClick={onRetry} disabled={retrying}>{retrying ? 'Updating…' : 'Try again'}</button>
      </div>
      {failure.raw && (
        <details className="sync-details">
          <summary>Details</summary>
          <pre>{failure.raw}</pre>
        </details>
      )}
    </div>
  )
}
