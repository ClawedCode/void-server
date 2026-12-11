import React from 'react';
import { Dices, Eye, Film, Shuffle, RotateCcw, FileCode } from 'lucide-react';
import { CustomSelect, Tabs } from '@void/components/ui';
import { FORMAT_OPTIONS, paramStep } from '../lib/view.js';

const MODES = [
  { id: 'skill', label: 'Skill' },
  { id: 'import', label: 'Import HTML' },
];

const ParamSlider = ({ param, value, onChange }) => (
  <label className="block space-y-1">
    <span className="flex justify-between text-sm">
      <span className="text-text-secondary">{param.label}</span>
      <span className="font-mono text-text-primary">{value}</span>
    </span>
    <input
      type="range"
      className="w-full accent-[var(--color-primary)]"
      min={param.min}
      max={param.max}
      step={paramStep(param)}
      value={value}
      onChange={e => onChange(param.name, Number(e.target.value))}
      aria-label={param.label}
      data-testid={`param-${param.name}`}
    />
  </label>
);

const NumberField = ({ label, value, onChange, testId, ...rest }) => (
  <label className="block">
    <span className="form-label">{label}</span>
    <input
      className="form-input w-full"
      inputMode="decimal"
      value={value}
      onChange={e => onChange(e.target.value)}
      data-testid={testId}
      {...rest}
    />
  </label>
);

// Left column: what to render (a skill with params, seed and profile, or pasted HTML), the video
// settings, and the Preview / Render buttons.
export default function SourcePanel({
  source,
  setSource,
  skills,
  skill,
  profiles,
  settings,
  setSettings,
  title,
  setTitle,
  importResult,
  busy,
  onVary,
  onNewSeed,
  onResetParams,
  onCheckImport,
  onPreview,
  onRender,
}) {
  const setField = (field, value) => setSource(prev => ({ ...prev, [field]: value }));
  const setParam = (name, value) => setSource(prev => ({ ...prev, params: { ...prev.params, [name]: value } }));
  const setSetting = field => value => setSettings(prev => ({ ...prev, [field]: value }));

  return (
    <section className="card space-y-4" aria-label="Source" data-testid="animation-source">
      <Tabs
        tabs={MODES}
        value={source.mode}
        onChange={mode => setField('mode', mode)}
        label="Source"
        testId="animation-mode"
      />

      {source.mode === 'skill' ? (
        <div className="space-y-4">
          <div>
            <span className="form-label">Skill</span>
            <CustomSelect
              label="Skill"
              options={skills.map(s => ({ value: s.id, label: s.name, description: `${s.kind} · v${s.version}` }))}
              value={source.skillId}
              onChange={value => setField('skillId', value)}
              id="animation-skill"
            />
          </div>
          {skill && (
            <>
              <p className="text-sm text-text-secondary">{skill.description}</p>
              <div className="flex flex-wrap gap-1">
                {skill.tags.map(tag => (
                  <span key={tag} className="badge badge-secondary">
                    {tag}
                  </span>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                {skill.params.map(param => (
                  <ParamSlider
                    key={param.name}
                    param={param}
                    value={source.params[param.name] ?? param.default}
                    onChange={setParam}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-32">
                  <NumberField label="Seed" value={source.seed} onChange={v => setField('seed', v)} testId="animation-seed" />
                </div>
                <button type="button" className="btn btn-secondary flex items-center gap-1" onClick={onNewSeed} title="New random seed">
                  <Dices className="w-4 h-4" aria-hidden="true" /> Seed
                </button>
                <div className="w-40">
                  <span className="form-label">Profile</span>
                  <CustomSelect
                    label="Variation profile"
                    options={[{ value: '', label: 'None' }, ...profiles.map(p => ({ value: p, label: p }))]}
                    value={source.profile}
                    onChange={value => setField('profile', value)}
                    id="animation-profile"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-secondary flex items-center gap-1"
                  onClick={onVary}
                  title="Derive params from the seed and profile"
                  data-testid="animation-vary"
                >
                  <Shuffle className="w-4 h-4" aria-hidden="true" /> Vary
                </button>
                <button type="button" className="btn btn-secondary flex items-center gap-1" onClick={onResetParams}>
                  <RotateCcw className="w-4 h-4" aria-hidden="true" /> Defaults
                </button>
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer text-text-secondary">Technique guide</summary>
                <pre className="mt-2 whitespace-pre-wrap font-mono text-xs text-text-secondary" data-testid="animation-guide">
                  {skill.doc}
                </pre>
              </details>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-text-secondary">
            Paste a self-contained page with one {'<canvas>'} and inline scripts that define{' '}
            <code className="font-mono">render(ctx, info)</code> or <code className="font-mono">draw(t)</code> (t in
            seconds). Nothing may load from the network.
          </p>
          <textarea
            className="form-input w-full font-mono text-xs h-48"
            value={source.html}
            onChange={e => setField('html', e.target.value)}
            placeholder="<canvas width=&quot;480&quot; height=&quot;270&quot;></canvas><script>function draw (t) { ... }</script>"
            aria-label="HTML sketch"
            data-testid="animation-html"
          />
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-32">
              <NumberField label="Seed" value={source.seed} onChange={v => setField('seed', v)} />
            </div>
            <button type="button" className="btn btn-secondary flex items-center gap-1" onClick={onCheckImport} disabled={busy}>
              <FileCode className="w-4 h-4" aria-hidden="true" /> Check
            </button>
          </div>
          {importResult?.error && (
            <div className="banner-danger rounded-lg p-3 text-sm space-y-1" role="alert" data-testid="animation-import-error">
              <strong>Cannot import this HTML</strong>
              <ul className="list-disc pl-5">
                {(importResult.error.reasons || [importResult.error.message]).map(reason => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
          {importResult?.ok && (
            <div className="banner-success rounded-lg p-3 text-sm space-y-1" role="status">
              <strong>
                Imported as {importResult.ok.pattern === 'draw' ? 'draw(t)' : 'render(ctx, info)'} at {importResult.ok.width}×
                {importResult.ok.height}
              </strong>
              {importResult.ok.notes.map(note => (
                <p key={note}>{note}</p>
              ))}
            </div>
          )}
        </div>
      )}

      <fieldset className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <legend className="form-label">Video</legend>
        <NumberField label="Width" value={settings.width} onChange={setSetting('width')} />
        <NumberField label="Height" value={settings.height} onChange={setSetting('height')} />
        <NumberField label="FPS" value={settings.fps} onChange={setSetting('fps')} />
        <NumberField label="Seconds" value={settings.durationSec} onChange={setSetting('durationSec')} testId="animation-duration" />
        <div>
          <span className="form-label">Format</span>
          <CustomSelect label="Format" options={FORMAT_OPTIONS} value={settings.format} onChange={setSetting('format')} />
        </div>
      </fieldset>
      <label className="block">
        <span className="form-label">Title (optional)</span>
        <input className="form-input w-full" value={title} maxLength={80} onChange={e => setTitle(e.target.value)} />
      </label>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-secondary flex items-center gap-2"
          onClick={onPreview}
          disabled={busy}
          data-testid="animation-preview"
        >
          <Eye className="w-4 h-4" aria-hidden="true" /> Preview frame
        </button>
        <button
          type="button"
          className="btn btn-primary flex items-center gap-2"
          onClick={onRender}
          disabled={busy}
          data-testid="animation-render"
        >
          <Film className="w-4 h-4" aria-hidden="true" /> Render video
        </button>
      </div>
    </section>
  );
}
