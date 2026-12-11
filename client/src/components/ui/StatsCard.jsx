import React from 'react';

const TONES = {
  primary: 'text-primary',
  accent: 'text-accent',
  highlight: 'text-highlight',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
  info: 'text-info',
};

// A labelled figure. With onClick it renders as a button.
function StatsCard({
  label,
  value,
  icon: Icon,
  hint,
  tone = 'primary',
  onClick,
  className = '',
  testId,
}) {
  const color = TONES[tone] || TONES.primary;
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`card flex items-start gap-3 text-left w-full ${onClick ? 'hover:border-primary/50 transition-colors' : ''} ${className}`}
      data-testid={testId}
    >
      {Icon && (
        <div className={`p-2 rounded bg-surface-raised flex-shrink-0 ${color}`}>
          <Icon className="w-5 h-5" aria-hidden="true" />
        </div>
      )}
      <div className="min-w-0">
        <div className="text-xs uppercase tracking-wide text-text-tertiary">{label}</div>
        <div className={`text-2xl font-bold truncate ${color}`}>{value}</div>
        {hint && <div className="text-xs text-text-secondary mt-0.5">{hint}</div>}
      </div>
    </Tag>
  );
}

export default StatsCard;
