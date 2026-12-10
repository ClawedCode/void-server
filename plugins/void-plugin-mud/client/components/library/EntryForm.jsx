import { useState } from 'react';
import LibraryModal from './LibraryModal';

// Field values live at dotted paths such as "narrationStyle.tone"
const getPath = (obj, path) => path.split('.').reduce((value, key) => value?.[key], obj);

const setPath = (obj, path, value) => {
  const [head, ...rest] = path.split('.');
  return { ...obj, [head]: rest.length ? setPath(obj[head] || {}, rest.join('.'), value) : value };
};

const toList = text => text.split(',').map(part => part.trim()).filter(Boolean);

const FieldInput = ({ field, value, onChange, disabled }) => {
  const id = `field-${field.key}`;
  if (field.type === 'textarea') {
    return <textarea id={id} rows={field.rows || 3} required={field.required} value={value ?? ''} onChange={e => onChange(e.target.value)} className="form-input" />;
  }
  if (field.type === 'select') {
    return (
      <select id={id} required={field.required} value={value ?? field.options[0]} onChange={e => onChange(e.target.value)} className="form-input">
        {field.options.map(option => {
          const [optionValue, label] = Array.isArray(option) ? option : [option, option];
          return <option key={optionValue} value={optionValue}>{label}</option>;
        })}
      </select>
    );
  }
  if (field.type === 'list') {
    return <input id={id} type="text" value={(value || []).join(', ')} onChange={e => onChange(toList(e.target.value))} placeholder={field.placeholder} className="form-input" />;
  }
  if (field.type === 'boolean') {
    return <input id={id} type="checkbox" checked={!!value} onChange={e => onChange(e.target.checked)} />;
  }
  if (field.type === 'number') {
    return <input id={id} type="number" required={field.required} value={value ?? ''} onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} className="form-input" />;
  }
  return (
    <input
      id={id}
      type="text"
      required={field.required}
      disabled={disabled}
      value={value ?? ''}
      onChange={e => onChange(e.target.value)}
      placeholder={field.placeholder}
      className="form-input disabled:opacity-50"
    />
  );
};

// Generic create/edit form. `entry` is null when creating; fields with lockOnEdit freeze while editing.
export default function EntryForm({ title, fields, defaults, entry, onSave, onCancel }) {
  const [data, setData] = useState(entry || defaults);
  const [saving, setSaving] = useState(false);

  const submit = async e => {
    e.preventDefault();
    setSaving(true);
    await onSave(data);
    setSaving(false);
  };

  return (
    <LibraryModal title={title} onClose={onCancel}>
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map(field => (
            <div key={field.key} className={field.wide ? 'sm:col-span-2' : ''}>
              <label className="form-label" htmlFor={`field-${field.key}`}>
                {field.label}{field.required ? ' *' : ''}
              </label>
              <FieldInput
                field={field}
                value={getPath(data, field.key)}
                onChange={value => setData(prev => setPath(prev, field.key, value))}
                disabled={field.lockOnEdit && !!entry}
              />
              {field.hint && <p className="text-xs text-[var(--color-text-secondary)] mt-1">{field.hint}</p>}
            </div>
          ))}
        </div>
        <div className="flex gap-2 pt-2">
          <button type="submit" disabled={saving} className="btn btn-primary flex-1">Save</button>
          <button type="button" onClick={onCancel} className="btn btn-secondary flex-1">Cancel</button>
        </div>
      </form>
    </LibraryModal>
  );
}
