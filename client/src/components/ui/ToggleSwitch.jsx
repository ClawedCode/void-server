import React from 'react';

// On/off switch over a native checkbox. `ariaLabel` names it when there is no visible `label`.
function ToggleSwitch({ enabled, onChange, disabled = false, label, ariaLabel, testId }) {
  return (
    <div className="flex items-center gap-3">
      {label && (
        <span className={`text-sm font-medium ${enabled ? 'text-success' : 'text-text-tertiary'}`}>
          {label}
        </span>
      )}
      <label className="inline-flex relative items-center cursor-pointer" data-testid={testId}>
        <input
          type="checkbox"
          role="switch"
          aria-label={label || ariaLabel}
          className="sr-only peer"
          checked={enabled}
          onChange={e => onChange(e.target.checked)}
          disabled={disabled}
        />
        <div
          className={`
          w-11 h-6
          bg-surface-raised
          border border-border
          peer-focus-visible:outline-none
          peer-focus-visible:ring-2
          peer-focus-visible:ring-primary
          rounded-full
          peer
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
          ${disabled ? 'opacity-50 cursor-not-allowed' : ''}
        `}
        />
      </label>
    </div>
  );
}

export default ToggleSwitch;
