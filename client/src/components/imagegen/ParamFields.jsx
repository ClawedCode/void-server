import React from 'react';
import { CustomSelect } from '../ui';
import { numericFields, placeholderFor, supports, PARAM_LABELS } from '../../lib/imagegen';

// Parameter inputs generated from an adapter's paramSpec: the Images form and the defaults editor in Settings ›
// Images. Values are strings; an empty field falls back to the default shown as its placeholder. `hide` lists
// fields not to show (strength without a start image).
const ParamFields = ({ adapter, values, onChange, testIdPrefix, hide = [] }) => {
  const fields = numericFields(adapter).filter(field => !hide.includes(field.name));
  const set = name => event => onChange(name, event.target.value);

  return (
    <div className="space-y-3">
      {supports(adapter, 'negativePrompt') && (
        <label className="block">
          <span className="text-sm text-text-secondary">{PARAM_LABELS.negativePrompt}</span>
          <textarea
            className="form-input w-full mt-1"
            rows={2}
            maxLength={adapter.paramSpec.negativePrompt.maxLength}
            value={values.negativePrompt ?? ''}
            placeholder={placeholderFor(adapter, 'negativePrompt') || 'Nothing to avoid'}
            onChange={set('negativePrompt')}
            data-testid={`${testIdPrefix}-negativePrompt-input`}
          />
        </label>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {fields.map(field =>
          field.name === 'size' ? (
            <div key="size" className="col-span-2">
              <span className="text-sm text-text-secondary">{field.label}</span>
              <div className="mt-1" data-testid={`${testIdPrefix}-size-select`}>
                <CustomSelect
                  label={field.label}
                  value={values.size ?? ''}
                  onChange={value => onChange('size', value)}
                  options={[
                    { value: '', label: 'Default' },
                    ...field.options.map(size => ({
                      value: size,
                      label: size.replace('x', ' × '),
                    })),
                  ]}
                />
              </div>
            </div>
          ) : (
            <label key={field.name} className="block">
              <span className="text-sm text-text-secondary">{field.label}</span>
              <input
                type="number"
                className="form-input w-full mt-1"
                min={field.rule.min}
                max={field.rule.max}
                step={field.rule.step}
                value={values[field.name] ?? ''}
                placeholder={placeholderFor(adapter, field.name)}
                onChange={set(field.name)}
                data-testid={`${testIdPrefix}-${field.name}-input`}
              />
            </label>
          )
        )}
      </div>
    </div>
  );
};

export default ParamFields;
