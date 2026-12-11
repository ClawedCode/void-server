import React, { useId } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useListbox } from './useListbox';

// Multi-value select (aria-multiselectable listbox). Enter/Space/click toggle an option and keep
// the list open. options: [{ value, label, description?, disabled? }]; value: array of values;
// onChange(nextValues).
function MultiSelect({
  options = [],
  value = [],
  onChange,
  placeholder = 'Select...',
  label,
  disabled = false,
  maxShown = 2,
  id,
  className = '',
  testId = 'multi-select',
}) {
  const autoId = useId();
  const baseId = id ?? autoId;
  const chosen = new Set(value);
  const selectedLabels = options.filter(o => chosen.has(o.value)).map(o => o.label);
  const firstSelected = options.findIndex(o => chosen.has(o.value));
  const { open, active, setActive, rootRef, listRef, toggle, choose, onKeyDown } = useListbox({
    options,
    selectedIndex: firstSelected,
    disabled,
    closeOnChoose: false,
    onChoose: index => {
      const v = options[index].value;
      onChange?.(chosen.has(v) ? value.filter(x => x !== v) : [...value, v]);
    },
  });
  const optionId = i => `${baseId}-option-${i}`;
  const summary =
    selectedLabels.length === 0
      ? placeholder
      : selectedLabels.length <= maxShown
        ? selectedLabels.join(', ')
        : `${selectedLabels.length} selected`;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <div
        role="combobox"
        id={baseId}
        tabIndex={disabled ? -1 : 0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${baseId}-listbox`}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-label={label}
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && toggle()}
        onKeyDown={onKeyDown}
        className={`form-input flex items-center justify-between gap-2 text-left select-none ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
        data-testid={testId}
      >
        <span className={`truncate ${selectedLabels.length ? '' : 'text-text-tertiary'}`}>
          {summary}
        </span>
        <ChevronDown
          className={`w-4 h-4 flex-shrink-0 text-text-secondary transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </div>
      {open && (
        <ul
          ref={listRef}
          role="listbox"
          id={`${baseId}-listbox`}
          aria-label={label}
          aria-multiselectable="true"
          tabIndex={-1}
          onMouseDown={event => event.preventDefault()}
          className="absolute z-50 mt-1 w-full max-h-60 overflow-auto rounded border border-border bg-surface-solid shadow-xl py-1"
          data-testid={`${testId}-listbox`}
        >
          {options.map((option, i) => {
            const isChosen = chosen.has(option.value);
            return (
              <li
                key={String(option.value)}
                id={optionId(i)}
                role="option"
                aria-selected={isChosen}
                aria-disabled={option.disabled || undefined}
                data-index={i}
                onClick={() => choose(i)}
                onMouseEnter={() => !option.disabled && setActive(i)}
                className={`px-3 py-2 flex items-center gap-2 text-sm ${
                  option.disabled
                    ? 'text-text-disabled cursor-not-allowed'
                    : i === active
                      ? 'bg-primary/15 text-text-primary cursor-pointer'
                      : 'text-text-primary cursor-pointer'
                }`}
                data-testid={`${testId}-option-${option.value}`}
              >
                <span
                  aria-hidden="true"
                  className={`w-4 h-4 flex-shrink-0 rounded-sm border flex items-center justify-center ${
                    isChosen ? 'bg-primary border-primary text-on-primary' : 'border-border-strong'
                  }`}
                >
                  {isChosen && <Check className="w-3 h-3" />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate">{option.label}</span>
                  {option.description && (
                    <span className="block text-xs text-text-tertiary">{option.description}</span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default MultiSelect;
