import React from 'react'
import ReactDOM from 'react-dom/client'
import 'dockview-react/dist/styles/dockview.css'
import 'highlight.js/styles/github-dark.css'
import App from './App'
import './styles.css'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
