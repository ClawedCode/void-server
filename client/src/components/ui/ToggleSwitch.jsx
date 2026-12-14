import React from 'react';

// On/off switch over a native checkbox. The visible `label` is part of the clickable area, which is at least 44 px
// tall on phones (touch-target). `ariaLabel` names it when there is no label, or when the label is only a state.
function ToggleSwitch({ enabled, onChange, disabled = false, label, ariaLabel, testId }) {
  return (
    <label
      className={`touch-target inline-flex items-center gap-3 ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
      data-testid={testId}
    >
      {label && (
        <span className={`text-sm font-medium ${enabled ? 'text-success' : 'text-text-tertiary'}`}>
          {label}
        </span>
      )}
      <span className="relative inline-flex items-center">
        <input
          type="checkbox"
          role="switch"
          aria-label={ariaLabel || label}
          className="sr-only peer"
          checked={enabled}
          onChange={e => onChange(e.target.checked)}
          disabled={disabled}
        />
        <span
          aria-hidden="true"
          className={`
          block
          w-11 h-6
          bg-surface-raised
          border border-border
          peer-focus-visible:outline-none
          peer-focus-visible:ring-2
          peer-focus-visible:ring-primary
          rounded-full
          peer-checked:after:translate-x-full
          rtl:peer-checked:after:-translate-x-full
          after:content-['']
          after:absolute
          after:top-[2px]
          after:start-[2px]
          after:bg-text-secondary
          peer-checked:after:bg-on-primary
          after:rounded-full
          after:h-5
          after:w-5
          after:transition-all
          peer-checked:bg-success
          peer-checked:border-success
          ${disabled ? 'opacity-50' : ''}
        `}
        />
      </span>
    </label>
  );
}

export default ToggleSwitch;
