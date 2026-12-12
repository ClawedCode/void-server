import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import EmptyState from './EmptyState.jsx';

// A view whose data could not be loaded: what failed, the server's message and a Retry button
// (instead of a spinner that never ends). `error` is an Error or a message string.
function LoadError({
  title,
  error,
  onRetry,
  compact = false,
  className = '',
  testId = 'load-error',
}) {
  return (
    <div role="alert">
      <EmptyState
        icon={AlertTriangle}
        title={title}
        hint={typeof error === 'string' ? error : error?.message}
        compact={compact}
        className={className}
        testId={testId}
        action={
          onRetry && (
            <button
              type="button"
              onClick={() => onRetry()}
              className="btn btn-secondary inline-flex items-center gap-2"
              data-testid={`${testId}-retry`}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Retry
            </button>
          )
        }
      />
    </div>
  );
}

export default LoadError;
