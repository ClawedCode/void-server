import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Play } from 'lucide-react';
import { CustomSelect } from '../ui';
import { apiJson } from '../../utils/api';
import {
  AUDIO_FORMATS,
  DEFAULT_FORM,
  FORMAT_OPTIONS,
  KIND_OPTIONS,
  buildRenderRequest,
} from '../../lib/renders';
import glslExample from './examples/glsl.txt?raw';
import canvasExample from './examples/canvas.txt?raw';
import threeExample from './examples/three.txt?raw';

const EXAMPLES = { glsl: glslExample, canvas: canvasExample, three: threeExample };

const NumberField = ({ id, label, value, onChange, step = '1', min, max }) => (
  <label className="block" htmlFor={id}>
    <span className="form-label">{label}</span>
    <input
      id={id}
      type="number"
      className="form-input"
      value={value}
      step={step}
      min={min}
      max={max}
      onChange={event => onChange(event.target.value)}
      data-testid={id}
    />
  </label>
);

// New render: kind, code (starting from an example per kind), size, timing and output format.
// A code error comes back as a 422 naming the line; it is shown under the editor.
const RenderForm = ({ onQueued }) => {
  const [form, setForm] = useState({ ...DEFAULT_FORM, code: EXAMPLES[DEFAULT_FORM.kind] });
  const [submitting, setSubmitting] = useState(false);
  const [codeError, setCodeError] = useState(null);

  const set = field => value => setForm(prev => ({ ...prev, [field]: value }));

  // Switching kind swaps in that kind's example, unless the code was edited
  const changeKind = kind =>
    setForm(prev => ({
      ...prev,
      kind,
      code:
        Object.values(EXAMPLES).includes(prev.code) || !prev.code.trim()
          ? EXAMPLES[kind]
          : prev.code,
    }));

  const submit = async event => {
    event.preventDefault();
    setSubmitting(true);
    setCodeError(null);
    const result = await apiJson('/api/media/renders', {
      method: 'POST',
      body: buildRenderRequest(form),
    }).then(
      body => ({ body }),
      error => ({ error })
    );
    setSubmitting(false);
    if (result.error) {
      setCodeError(result.error.message);
      toast.error(`Render not started: ${result.error.message}`);
      return;
    }
    toast.success('Render queued');
    onQueued(result.body.id);
  };

  const isPng = form.format === 'png';

  return (
    <form className="card space-y-4" onSubmit={submit} data-testid="render-form">
      <h2 className="text-lg font-semibold text-text-primary">New render</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <span className="form-label">Kind</span>
          <CustomSelect
            label="Kind"
            options={KIND_OPTIONS}
            value={form.kind}
            onChange={changeKind}
            testId="render-kind"
          />
        </div>
        <div>
          <span className="form-label">Format</span>
          <CustomSelect
            label="Format"
            options={FORMAT_OPTIONS}
            value={form.format}
            onChange={set('format')}
            testId="render-format"
          />
        </div>
      </div>

      <label className="block" htmlFor="render-code">
        <span className="form-label">Code</span>
        <textarea
          id="render-code"
          className="form-input font-mono text-xs"
          rows={16}
          spellCheck={false}
          value={form.code}
          onChange={event => set('code')(event.target.value)}
          aria-invalid={codeError ? 'true' : undefined}
          aria-describedby={codeError ? 'render-code-error' : undefined}
          data-testid="render-code"
        />
      </label>
      {codeError && (
        <p
          id="render-code-error"
          role="alert"
          className="text-sm text-error font-mono whitespace-pre-wrap break-words"
          data-testid="render-code-error"
        >
          {codeError}
        </p>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <NumberField
          id="render-width"
          label="Width (px)"
          value={form.width}
          onChange={set('width')}
          min="16"
          max="1920"
        />
        <NumberField
          id="render-height"
          label="Height (px)"
          value={form.height}
          onChange={set('height')}
          min="16"
          max="1920"
        />
        <NumberField
          id="render-fps"
          label="Frames per second"
          value={form.fps}
          onChange={set('fps')}
          min="1"
          max="60"
        />
        {isPng ? (
          <NumberField
            id="render-at"
            label="Frame at (s)"
            value={form.atSec}
            onChange={set('atSec')}
            step="any"
            min="0"
            max="60"
          />
        ) : (
          <NumberField
            id="render-duration"
            label="Duration (s)"
            value={form.durationSec}
            onChange={set('durationSec')}
            step="any"
            min="0"
            max="60"
          />
        )}
        <NumberField
          id="render-seed"
          label="Seed"
          value={form.seed}
          onChange={set('seed')}
          min="0"
        />
      </div>

      {AUDIO_FORMATS.includes(form.format) && (
        <label className="block" htmlFor="render-audio">
          <span className="form-label">
            Audio (optional, a file inside data/, e.g. audio/library/track.wav)
          </span>
          <input
            id="render-audio"
            type="text"
            className="form-input"
            value={form.audio}
            onChange={event => set('audio')(event.target.value)}
            data-testid="render-audio"
          />
        </label>
      )}

      <p className="text-xs text-text-tertiary">
        Frames are drawn at fixed times (frame / fps), so the same code always renders the same
        video. Up to 1920 px a side, 60 fps, 60 s and 3600 frames.
      </p>
      <button
        type="submit"
        className="btn btn-primary inline-flex items-center gap-2"
        disabled={submitting}
        data-testid="render-submit"
      >
        <Play className="w-4 h-4" aria-hidden="true" />
        {submitting ? 'Checking the code…' : 'Render'}
      </button>
    </form>
  );
};

export default RenderForm;
