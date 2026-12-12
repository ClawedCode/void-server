import React from 'react';

// Thin progress bar (role="progressbar"). A null value shows an indeterminate, pulsing bar.
function ProgressBar({ value, max = 100, label = 'Progress', className = '', testId }) {
  const indeterminate = value == null || !(max > 0);
  const percent = indeterminate ? 100 : Math.min(100, Math.max(0, Math.round((value / max) * 100)));
  return (
    <div
      className={`h-1.5 rounded bg-surface-raised overflow-hidden ${className}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : percent}
      aria-label={label}
      data-testid={testId}
    >
      <div
        className={`h-full bg-primary transition-all ${indeterminate ? 'animate-pulse' : ''}`}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

export default ProgressBar;
