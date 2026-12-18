import './frameGuard'
import React from 'react'
import ReactDOM from 'react-dom/client'
import 'dockview-react/dist/styles/dockview.css'
import './lib/theme'
import App from './App'
import './styles.css'
import './tabstrips.css'

/** A render crash shows the error and a way out instead of a blank window. */
class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(e: unknown) {
    return { error: String(e) }
  }
  reset = () => {
    Object.keys(localStorage).filter((k) => k.startsWith('margin.')).forEach((k) => localStorage.removeItem(k))
    location.reload()
  }
  render() {
    if (this.state.error === null) return this.props.children
    return (
      <div className="empty">
        <p>Margin hit an error: {this.state.error}</p>
        <p>
          <button onClick={() => location.reload()}>Reload</button>{' '}
          <button onClick={this.reset}>Reset saved layout and settings, then reload</button>
        </p>
      </div>
    )
  }
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
