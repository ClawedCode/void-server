import React from 'react';

// Placeholder for an empty list or view: icon, title, a hint on what to do, an optional action.
function EmptyState({
  icon: Icon,
  title,
  hint,
  action,
  compact = false,
  className = '',
  testId = 'empty-state',
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center text-center gap-2 ${compact ? 'p-4' : 'p-10'} ${className}`}
      data-testid={testId}
    >
      {Icon && (
        <Icon
          className={`${compact ? 'w-6 h-6' : 'w-10 h-10'} text-text-tertiary`}
          aria-hidden="true"
        />
      )}
      {title && <p className="font-medium text-text-primary">{title}</p>}
      {hint && <p className="text-sm text-text-tertiary max-w-md">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export default EmptyState;
