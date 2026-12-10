import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

export const inputClass =
  'w-full px-3 py-2 rounded bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm focus:outline-none focus:border-[var(--color-primary)] disabled:opacity-50';

const PILL_TONES = {
  success:
    'text-[var(--color-success)] border-[var(--color-success)]/40 bg-[var(--color-success)]/10',
  warning:
    'text-[var(--color-warning)] border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10',
  error: 'text-[var(--color-error)] border-[var(--color-error)]/40 bg-[var(--color-error)]/10',
  muted:
    'text-[var(--color-text-secondary)] border-[var(--color-border)] bg-[var(--color-background)]',
};

export const Pill = ({ tone = 'muted', children, ...rest }) => (
  <span
    className={`inline-block text-xs px-2 py-0.5 rounded-full border ${PILL_TONES[tone]}`}
    {...rest}
  >
    {children}
  </span>
);

// Shown instead of actions when the server says the feature is unavailable (Docker).
export const UnavailableNotice = ({ reason }) => (
  <div className="card text-sm text-[var(--color-text-secondary)]" data-testid="ai-unavailable">
    {reason || 'Not available here'}
  </div>
);

// Collapsible streamed log; auto-scrolls to the newest line.
export const StreamLog = ({ lines, running, error, testId }) => {
  const [open, setOpen] = useState(true);
  const endRef = useRef(null);
  useEffect(() => {
    if (open) endRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [lines, open]);
  if (!lines.length && !error && !running) return null;
  return (
    <div className="space-y-1" data-testid={testId}>
      <button
        onClick={() => setOpen(o => !o)}
        className="text-xs text-[var(--color-text-secondary)] flex items-center gap-1"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        Log ({lines.length} lines)
      </button>
      {open && (
        <pre className="text-xs font-mono max-h-48 overflow-auto p-2 rounded bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text-secondary)] whitespace-pre-wrap">
          {lines.join('\n')}
          {error && `\n${error}`}
          <span ref={endRef} />
        </pre>
      )}
    </div>
  );
};

// In-app two-click confirm: first click arms, second click runs; disarms after a few seconds.
export const ConfirmButton = ({
  label,
  confirmLabel = 'Confirm?',
  onConfirm,
  disabled,
  className,
  testId,
}) => {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      disabled={disabled}
      data-testid={testId}
      className={`${armed ? 'btn btn-danger' : 'btn btn-secondary'} text-xs py-1 px-3 ${className || ''}`}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? confirmLabel : label}
    </button>
  );
};
