import React from 'react';

export const Section = ({ icon: Icon, title, children, testId, actions }) => (
  <div className="card space-y-4" data-testid={testId}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <Icon className="w-5 h-5 text-primary" />
        {title}
      </h2>
      {actions}
    </div>
    {children}
  </div>
);

export const NumberField = ({ label, value, onChange, step = 1, min, max, testId }) => (
  <label className="block">
    <span className="form-label">{label}</span>
    <input
      type="number"
      className="form-input w-full"
      value={value}
      step={step}
      min={min}
      max={max}
      onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))}
      data-testid={testId}
    />
  </label>
);
