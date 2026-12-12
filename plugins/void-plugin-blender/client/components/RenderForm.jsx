import React, { useState } from 'react';
import { Clapperboard } from 'lucide-react';
import toast from 'react-hot-toast';
import { ToggleSwitch } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { buildRenderRequest, defaultValues, visibleFields } from '../lib/studio.js';

const stepFor = spec => (spec.type === 'int' ? 1 : spec.max - spec.min <= 1 ? 0.05 : 0.1);

// One input for a parameter, by its schema type
const Field = ({ name, spec, value, onChange }) => {
  const id = `blender-field-${name}`;
  if (spec.type === 'bool') {
    return (
      <div className="flex items-end pb-2" data-testid={id}>
        <ToggleSwitch enabled={Boolean(value)} onChange={onChange} label={spec.label} />
      </div>
    );
  }
  let input = null;
  if (spec.type === 'enum') {
    input = (
      <select id={id} className="form-input w-full" value={value} onChange={e => onChange(e.target.value)} data-testid={id}>
        {spec.values.map(option => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  } else if (spec.type === 'color') {
    input = (
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="color"
          className="h-10 w-12 rounded border border-border bg-transparent cursor-pointer"
          value={value}
          onChange={e => onChange(e.target.value)}
          data-testid={id}
        />
        <span className="font-mono text-xs text-text-secondary">{value}</span>
      </div>
    );
  } else if (spec.type === 'text') {
    input = (
      <input
        id={id}
        className="form-input w-full"
        value={value}
        maxLength={spec.maxLength}
        onChange={e => onChange(e.target.value)}
        data-testid={id}
      />
    );
  } else {
    input = (
      <input
        id={id}
        type="number"
        className="form-input w-full"
        min={spec.min}
        max={spec.max}
        step={stepFor(spec)}
        value={value}
        onChange={e => onChange(e.target.value)}
        data-testid={id}
      />
    );
  }
  return (
    <label className="block min-w-0" htmlFor={id}>
      <span className="form-label">{spec.label}</span>
      {input}
    </label>
  );
};

// Scene picker and the scene's parameter form
export default function RenderForm({ schema, ready, ffmpeg, onCreated }) {
  const { request } = usePluginApi();
  const scenes = Object.entries(schema.scenes);
  const [scene, setScene] = useState(scenes[0][0]);
  const [values, setValues] = useState(() => defaultValues(schema, scenes[0][0]));
  const [busy, setBusy] = useState(false);
  const specs = { ...schema.common, ...schema.scenes[scene].params };

  // A new scene keeps the shared settings and starts its own parameters from their defaults
  const pickScene = next => {
    setScene(next);
    setValues(current => ({
      ...defaultValues(schema, next),
      ...Object.fromEntries(Object.keys(schema.common).map(name => [name, current[name]])),
    }));
  };

  const set = name => value => setValues(current => ({ ...current, [name]: value }));

  const submit = async e => {
    e.preventDefault();
    if (values.output === 'mp4' && !ffmpeg) {
      toast.error('MP4 output needs ffmpeg, which was not found; render a PNG still instead');
      return;
    }
    setBusy(true);
    const data = await request('/renders', {
      method: 'POST',
      body: buildRenderRequest(schema, scene, values),
      failure: 'Could not start the render',
    });
    setBusy(false);
    if (!data) return;
    toast.success('Render queued');
    onCreated();
  };

  const fields = visibleFields(schema, scene, values);
  const sceneFields = fields.filter(name => !Object.hasOwn(schema.common, name));
  const commonFields = fields.filter(name => Object.hasOwn(schema.common, name));

  return (
    <form onSubmit={submit} className="card space-y-4" data-testid="blender-form">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <Clapperboard className="w-5 h-5 text-primary" />
        New render
      </h2>
      <fieldset className="space-y-2">
        <legend className="form-label">Scene</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {scenes.map(([id, info]) => (
            <label
              key={id}
              className={`flex gap-2 rounded-lg border p-3 cursor-pointer ${
                scene === id ? 'border-primary bg-surface-raised' : 'border-border'
              }`}
            >
              <input
                type="radio"
                name="blender-scene"
                className="mt-1 accent-primary"
                checked={scene === id}
                onChange={() => pickScene(id)}
                data-testid={`blender-scene-${id}`}
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-text-primary">{info.label}</span>
                <span className="block text-xs text-text-secondary">{info.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[...sceneFields, ...commonFields].map(name => (
          <Field key={name} name={name} spec={specs[name]} value={values[name]} onChange={set(name)} />
        ))}
      </div>
      <p className="text-xs text-text-tertiary">
        At most {schema.common.width.max} px a side and {schema.limits.maxPixels.toLocaleString()} pixels a frame; videos up to{' '}
        {schema.common.durationSec.max} s at {schema.common.fps.max} fps. Videos that fail the flash check are held back.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="submit" className="btn btn-primary" disabled={!ready || busy} data-testid="blender-render">
          {busy ? 'Queuing…' : 'Render'}
        </button>
      </div>
    </form>
  );
}
