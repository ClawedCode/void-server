import React, { useId } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useListbox } from './useListbox';

// Single-value select with listbox semantics and full keyboard support.
// options: [{ value, label, description?, disabled? }]; onChange(value, option).
function CustomSelect({
  options = [],
  value,
  onChange,
  placeholder = 'Select...',
  label,
  disabled = false,
  id,
  className = '',
  testId = 'custom-select',
}) {
  const autoId = useId();
  const baseId = id ?? autoId;
  const selectedIndex = options.findIndex(o => o.value === value);
  const selected = options[selectedIndex];
  const { open, active, setActive, rootRef, listRef, toggle, choose, onKeyDown } = useListbox({
    options,
    selectedIndex,
    disabled,
    closeOnChoose: true,
    onChoose: index => onChange?.(options[index].value, options[index]),
  });
  const optionId = i => `${baseId}-option-${i}`;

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
        <span className={`truncate ${selected ? '' : 'text-text-tertiary'}`}>
          {selected ? selected.label : placeholder}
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
          tabIndex={-1}
          onMouseDown={event => event.preventDefault()}
          className="absolute z-50 mt-1 w-full max-h-60 overflow-auto rounded border border-border bg-surface-solid shadow-xl py-1"
          data-testid={`${testId}-listbox`}
        >
          {options.map((option, i) => (
            <li
              key={String(option.value)}
              id={optionId(i)}
              role="option"
              aria-selected={i === selectedIndex}
              aria-disabled={option.disabled || undefined}
              data-index={i}
              onClick={() => choose(i)}
              onMouseEnter={() => !option.disabled && setActive(i)}
              className={`px-3 py-2 flex items-start justify-between gap-2 text-sm ${
                option.disabled
                  ? 'text-text-disabled cursor-not-allowed'
                  : i === active
                    ? 'bg-primary/15 text-text-primary cursor-pointer'
                    : 'text-text-primary cursor-pointer'
              }`}
              data-testid={`${testId}-option-${option.value}`}
            >
              <span className="min-w-0">
                <span className="block truncate">{option.label}</span>
                {option.description && (
                  <span className="block text-xs text-text-tertiary">{option.description}</span>
                )}
              </span>
              {i === selectedIndex && (
                <Check className="w-4 h-4 text-primary flex-shrink-0" aria-hidden="true" />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default CustomSelect;
