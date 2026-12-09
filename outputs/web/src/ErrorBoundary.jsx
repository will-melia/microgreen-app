import { Component } from 'react'

// If one page hits a bug, say so and keep the rest of the app usable, instead of a blank screen. Give it a key per page so moving on resets it.
export default class ErrorBoundary extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="dash"><section className="card" role="alert">
        <h1>This page hit a problem</h1>
        <p style={{ margin: '8px 0 14px' }}>Your data is safe: everything you saved is still there. Try again, or carry on with another page.</p>
        <p className="mono muted" style={{ marginBottom: 14 }}>{String(this.state.error?.message ?? this.state.error)}</p>
        <button type="button" onClick={() => this.setState({ error: null })}>Try again</button>
      </section></div>
    )
  }
}
