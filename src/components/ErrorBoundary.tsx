import React from "react";
import { forceQuitApp } from "../tauriBridge";

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="error-boundary-screen" role="alert">
        <div className="error-boundary-card">
          <h1 className="error-boundary-title">Interface Error</h1>
          <p className="error-boundary-message">
            {this.state.error.message || "An unexpected error occurred."}
          </p>
          <div className="error-boundary-actions">
            <button
              type="button"
              className="error-boundary-btn is-primary"
              onClick={() => window.location.reload()}
            >
              Reload Interface
            </button>
            <button
              type="button"
              className="error-boundary-btn is-danger"
              onClick={() => {
                void forceQuitApp();
              }}
            >
              Force Quit
            </button>
          </div>
        </div>
      </div>
    );
  }
}
