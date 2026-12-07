import { Component, type ReactNode } from 'react';

/** A failed release chunk or unexpected render error must not replace the whole app with a blank page. */
export class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main id="main" className="page cb-recovery" tabIndex={-1}>
        <h1>This page couldn’t load</h1>
        <p role="alert">Your connection or the page may have changed. Reload to get the current version.</p>
        <button className="btn" type="button" onClick={() => window.location.reload()}>Reload page</button>
        <a href="/">Return to the start page</a>
      </main>
    );
  }
}
