import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { isChunkLoadError } from '../../lib/chunkReload.js';
import { reportError } from '../../utils/error-reporter.js';

const keysChanged = (a = [], b = []) =>
  a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]));

// Catches render errors below it and shows a fallback with a retry. resetKeys (e.g. the route
// path) clear the error when they change, so navigating away recovers. React has no hook for
// error boundaries, so this one component is a class.
class ErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error(`❌ UI error: ${error?.message || error}`, info?.componentStack || '');
    reportError(error);
    this.props.onError?.(error, info);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && keysChanged(prevProps.resetKeys, this.props.resetKeys)) this.reset();
  }

  reset = () => {
    // A lazily loaded page (lazyWithReload) that failed to download imports again on retry
    this.state.error?.retryLoad?.();
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback({ error, reset: this.reset });

    const stale = isChunkLoadError(error);
    return (
      <div
        role="alert"
        className="card max-w-xl mx-auto my-8 space-y-4"
        data-testid="error-boundary"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-6 h-6 text-warning flex-shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <h2 className="text-lg font-semibold text-text-primary">
              {this.props.title ||
                (stale ? 'This page could not be loaded' : 'Something went wrong')}
            </h2>
            <p className="text-sm text-text-secondary">
              {stale
                ? 'Part of the app failed to download. The server may have been updated or restarted; reloading usually fixes it.'
                : 'This part of the app hit an error. The rest of void-server is still running.'}
            </p>
            {error?.message && (
              <p className="text-xs font-mono text-text-tertiary break-words">{error.message}</p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secondary flex items-center gap-2"
            onClick={this.reset}
            data-testid="error-boundary-retry"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            Try again
          </button>
          <button
            type="button"
            className="btn btn-primary flex items-center gap-2"
            onClick={() => window.location.reload()}
            data-testid="error-boundary-reload"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Reload page
          </button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
