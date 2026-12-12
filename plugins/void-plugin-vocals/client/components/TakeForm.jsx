import React, { useEffect, useState } from 'react';
import { Music, Sparkles } from 'lucide-react';
import toast from 'react-hot-toast';
import { usePluginApi } from '@void/contexts/PluginContext';
import { DEFAULT_FORM, NOTE_PRESETS, TEXT_MAX, buildTakeRequest, pickVoice } from '../lib/view.js';

const MODES = [
  { id: 'spoken', label: 'Spoken', hint: 'The voice as the engine speaks it' },
  { id: 'synth', label: 'Synth carrier', hint: 'Sung through a chord or note sequence' },
  { id: 'library', label: 'Library carrier', hint: 'Sung through a WAV track from your audio library' },
];

const Slider = ({ label, value, onChange, min, max, step, unit = '', testId }) => (
  <label className="block">
    <span className="form-label">
      <span className="flex justify-between gap-2">
        <span>{label}</span>
        <span className="font-mono">
          {value}
          {unit}
        </span>
      </span>
    </span>
    <input
      type="range"
      className="w-full accent-primary"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={e => onChange(Number(e.target.value))}
      data-testid={testId}
    />
  </label>
);

export default function TakeForm({ engines, onCreated }) {
  const { request } = usePluginApi();
  const [form, setForm] = useState(() => ({ ...DEFAULT_FORM, engine: engines[0]?.id || '' }));
  const [voices, setVoices] = useState([]);
  const [carriers, setCarriers] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = changes => setForm(current => ({ ...current, ...changes }));

  // The chosen engine's voices; keeps the voice when the new list still has it
  useEffect(() => {
    if (!form.engine) return undefined;
    const controller = new AbortController();
    request(`/engines/${form.engine}/voices`, { signal: controller.signal, failure: 'Could not list the voices' }).then(
      data => {
        if (!data) return;
        setVoices(data.voices);
        setForm(current => ({ ...current, voice: pickVoice(data.voices, current.voice) }));
      }
    );
    return () => controller.abort();
  }, [form.engine, request]);

  // Library tracks that can be a carrier, loaded the first time that mode is picked
  useEffect(() => {
    if (form.mode !== 'library' || carriers) return;
    request('/carriers', { failure: 'Could not list the library tracks' }).then(data => {
      if (!data) return;
      setCarriers(data.tracks);
      setForm(current => ({ ...current, trackId: current.trackId || data.tracks[0]?.id || '' }));
    });
  }, [form.mode, carriers, request]);

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    const data = await request('/takes', {
      method: 'POST',
      body: buildTakeRequest(form),
      failure: 'Could not start the take',
    });
    setBusy(false);
    if (!data) return;
    toast.success('Take queued');
    onCreated();
  };

  const canSubmit =
    !busy &&
    form.text.trim() &&
    form.engine &&
    form.voice &&
    (form.mode !== 'library' || form.trackId) &&
    (form.mode !== 'synth' || form.notes.trim());

  return (
    <form onSubmit={submit} className="card space-y-4" data-testid="vocals-form">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <Sparkles className="w-5 h-5 text-primary" />
        New take
      </h2>

      <label className="block">
        <span className="form-label">
          <span className="flex justify-between gap-2">
            <span>Text</span>
            <span className="text-text-tertiary">
              {form.text.length} / {TEXT_MAX}
            </span>
          </span>
        </span>
        <textarea
          className="form-input w-full"
          rows={4}
          maxLength={TEXT_MAX}
          value={form.text}
          onChange={e => set({ text: e.target.value })}
          placeholder="What should the voice say or sing?"
          data-testid="vocals-text"
        />
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="form-label">Engine</span>
          <select
            className="form-input w-full"
            value={form.engine}
            onChange={e => set({ engine: e.target.value })}
            disabled={!engines.length}
            data-testid="vocals-engine"
          >
            {!engines.length && <option value="">No engine available</option>}
            {engines.map(engine => (
              <option key={engine.id} value={engine.id}>
                {engine.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="form-label">Voice</span>
          <select
            className="form-input w-full"
            value={form.voice}
            onChange={e => set({ voice: e.target.value })}
            disabled={!voices.length}
            data-testid="vocals-voice"
          >
            {voices.map(voice => (
              <option key={voice.id} value={voice.id}>
                {voice.name}
                {voice.language ? ` (${voice.language})` : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className="form-label">Style</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {MODES.map(mode => (
            <label
              key={mode.id}
              className={`flex gap-2 rounded-lg border p-3 cursor-pointer ${
                form.mode === mode.id ? 'border-primary bg-surface-raised' : 'border-border'
              }`}
            >
              <input
                type="radio"
                name="vocals-mode"
                className="mt-1 accent-primary"
                checked={form.mode === mode.id}
                onChange={() => set({ mode: mode.id })}
                data-testid={`vocals-mode-${mode.id}`}
              />
              <span>
                <span className="block text-sm font-medium text-text-primary">{mode.label}</span>
                <span className="block text-xs text-text-secondary">{mode.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'synth' && (
        <div className="space-y-3" data-testid="vocals-synth">
          <label className="block">
            <span className="form-label">
              <span className="flex items-center gap-2">
                <Music className="w-4 h-4" aria-hidden="true" />
                Notes
              </span>
            </span>
            <input
              className="form-input w-full font-mono"
              value={form.notes}
              onChange={e => set({ notes: e.target.value })}
              data-testid="vocals-notes"
            />
            <span className="block mt-1 text-xs text-text-tertiary">
              A list such as C3 E3 G3 is one held chord. Add beats to play steps in order and loop: C3+E3:2 G3:1 (+ joins
              notes into a chord). MIDI numbers work too.
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            {NOTE_PRESETS.map(preset => (
              <button
                key={preset.label}
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => set({ notes: preset.notes })}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="form-label">Waveform</span>
              <select
                className="form-input w-full"
                value={form.waveform}
                onChange={e => set({ waveform: e.target.value })}
                data-testid="vocals-waveform"
              >
                <option value="saw">Saw (bright)</option>
                <option value="pulse">Pulse (hollow)</option>
              </select>
            </label>
            <label className="block">
              <span className="form-label">Tempo (bpm, for sequences)</span>
              <input
                type="number"
                className="form-input w-full"
                min={40}
                max={240}
                value={form.bpm}
                onChange={e => set({ bpm: e.target.value })}
                data-testid="vocals-bpm"
              />
            </label>
          </div>
        </div>
      )}

      {form.mode === 'library' && (
        <label className="block" data-testid="vocals-library">
          <span className="form-label">Carrier track</span>
          <select
            className="form-input w-full"
            value={form.trackId}
            onChange={e => set({ trackId: e.target.value })}
            disabled={!carriers?.length}
            data-testid="vocals-track"
          >
            {carriers && !carriers.length && <option value="">No WAV tracks in the library yet</option>}
            {carriers?.map(track => (
              <option key={track.id} value={track.id}>
                {track.id} ({track.mood})
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {form.mode !== 'spoken' && (
          <>
            <Slider label="Bands" value={form.bands} onChange={bands => set({ bands })} min={8} max={32} step={1} testId="vocals-bands" />
            <Slider
              label="Formant shift"
              value={form.formantShift}
              onChange={formantShift => set({ formantShift })}
              min={-12}
              max={12}
              step={1}
              unit=" st"
              testId="vocals-formant"
            />
            <Slider label="Mix (wet)" value={form.mix} onChange={mix => set({ mix })} min={0} max={1} step={0.05} testId="vocals-mix" />
          </>
        )}
        <Slider label="Peak level" value={form.peakDb} onChange={peakDb => set({ peakDb })} min={-24} max={-0.1} step={0.1} unit=" dB" testId="vocals-peak" />
      </div>

      <button type="submit" className="btn btn-primary" disabled={!canSubmit} data-testid="vocals-render">
        {busy ? 'Queuing...' : 'Render take'}
      </button>
    </form>
  );
}
