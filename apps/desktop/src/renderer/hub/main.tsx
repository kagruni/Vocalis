import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import '../shared/base.css'
import '../shared/markdown.css'
import './hub.css'
import { App } from './App'

/** Without this, one screen throwing while rendering would leave the whole window blank. */
class CrashGuard extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="crash">
        <h1>This screen ran into a problem</h1>
        <pre>{this.state.error.message}</pre>
        <div>
          <button type="button" className="button is-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    )
  }
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <CrashGuard>
    <App />
  </CrashGuard>,
)
