import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, ExternalLink, Save, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import useSseAction from './useSseAction';
import { Pill, StreamLog, inputClass } from './ui';
import { Spinner, confirm } from '../ui';
import { apiJson } from '../../utils/api';

const NATIVE_WARNING =
  "Native mode runs your own whisper-cli with Void Server's permissions instead of the sandbox. It only ever reads a recording Void Server checked and wrote out again, and the model file you chose, but the program itself is whatever is installed at that path.";

const MODES = [
  {
    id: 'docker',
    label: 'Docker sandbox',
    hint: 'Recommended: each recording is transcribed in a throwaway container with no network, a read-only file system and capped memory and time.',
  },
  {
    id: 'native',
    label: 'Native',
    hint: 'Your own whisper.cpp install (whisper-cli), for hosts without Docker or to use the GPU.',
  },
];

const megabytes = bytes => `${Math.round(bytes / 1e6)} MB`;

// The program's pill: the sandbox image or the native whisper-cli
const programPill = speech => {
  if (speech.details?.mode === 'native') {
    return speech.state === 'installed'
      ? ['warning', `Native ${speech.version || ''}`.trim()]
      : ['error', 'Not found'];
  }
  if (speech.state === 'installed') return ['success', `Built ${speech.version || ''}`.trim()];
  if (speech.state === 'outdated') return ['warning', 'Other version'];
  return ['muted', 'Not built'];
};

// One pinned model: size, download (checked against its SHA-256) or remove, and choosing it
const ModelRow = ({ model, chosen, onChoose, onChanged, busy }) => {
  const download = useSseAction(`/api/speech/models/${model.id}`);
  const [removing, setRemoving] = useState(false);

  const get = async () => {
    const ok = await download.run({});
    if (ok) toast.success(`${model.name} model downloaded`);
    else toast.error(`${model.name}: download failed`);
    onChanged();
  };

  const remove = async () => {
    const yes = await confirm({
      title: `Remove the ${model.name} model?`,
      body: `Deletes data/speech/models/ggml-${model.id}.bin (${megabytes(model.bytes)}). You can download it again.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!yes) return;
    setRemoving(true);
    await apiJson(`/api/speech/models/${model.id}`, { method: 'DELETE' }).then(
      () => toast.success(`${model.name} model removed`),
      err => toast.error(`Could not remove the model: ${err.message}`)
    );
    setRemoving(false);
    onChanged();
  };

  return (
    <li className="flex flex-wrap items-center gap-2 py-2 border-t border-border first:border-t-0">
      <label className="flex items-center gap-2 min-w-[12rem] flex-1 cursor-pointer touch-target">
        <input
          type="radio"
          name="speech-model"
          checked={chosen}
          onChange={() => onChoose(model.id)}
          disabled={busy}
          data-testid={`speech-model-choose-${model.id}`}
        />
        <span className="text-sm text-text-primary">
          {model.name}
          <span className="block text-xs text-text-secondary">
            {megabytes(model.bytes)} · {model.english ? 'English only' : 'about 100 languages'}
          </span>
        </span>
      </label>
      <Pill
        tone={model.installed ? 'success' : 'muted'}
        data-testid={`speech-model-pill-${model.id}`}
      >
        {model.installed ? 'Downloaded' : 'Not downloaded'}
      </Pill>
      {!model.installed && (
        <button
          type="button"
          onClick={get}
          disabled={download.running}
          className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
          data-testid={`speech-model-download-${model.id}`}
        >
          {download.running ? <Spinner size={12} inline /> : <Download className="w-3 h-3" />}
          Download
        </button>
      )}
      {download.running && (
        <button
          type="button"
          onClick={download.cancel}
          className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
        >
          <X className="w-3 h-3" />
          Cancel
        </button>
      )}
      {model.installed && (
        <button
          type="button"
          onClick={remove}
          disabled={removing}
          className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
          data-testid={`speech-model-remove-${model.id}`}
        >
          {removing ? <Spinner size={12} inline /> : <Trash2 className="w-3 h-3" />}
          Remove
        </button>
      )}
      {(download.running || download.lines.length > 0 || download.error) && (
        <div className="w-full">
          <StreamLog
            lines={download.lines}
            running={download.running}
            error={download.error}
            testId={`speech-model-log-${model.id}`}
          />
        </div>
      )}
    </li>
  );
};

/**
 * SpeechSection - local speech to text for chat dictation (ADR 0032): whisper.cpp in a Docker sandbox built on
 * this machine (or the owner's own whisper-cli in native mode), with a pinned model downloaded into
 * data/speech/models. Shown on the Software view.
 */
export default function SpeechSection() {
  const [speech, setSpeech] = useState(null);
  const [settings, setSettings] = useState(null);
  const [path, setPath] = useState('');
  const [language, setLanguage] = useState('auto');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const build = useSseAction('/api/speech/install');

  const load = useCallback(async () => {
    const body = await apiJson('/api/speech/settings').catch(err => {
      setError(err.message);
      return null;
    });
    if (!body) return;
    setError(null);
    setSpeech(body.speech);
    setSettings(body.settings);
    setPath(body.settings.whisper || '');
    setLanguage(body.settings.language);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (changes, done = 'Dictation settings saved') => {
    setSaving(true);
    const body = await apiJson('/api/speech/settings', { method: 'PUT', body: changes }).catch(
      err => {
        toast.error(`Could not save the dictation settings: ${err.message}`);
        return null;
      }
    );
    setSaving(false);
    if (!body) return;
    setSpeech(body.speech);
    setSettings(body.settings);
    setPath(body.settings.whisper || '');
    setLanguage(body.settings.language);
    toast.success(done);
  };

  const chooseMode = async mode => {
    if (mode === settings.mode) return;
    if (mode === 'native') {
      const yes = await confirm({
        title: 'Run whisper.cpp natively?',
        body: NATIVE_WARNING,
        confirmLabel: 'Use native mode',
        danger: true,
      });
      if (!yes) return;
    }
    save({ mode });
  };

  const runBuild = async () => {
    const ok = await build.run({});
    if (ok) toast.success('whisper.cpp image built');
    else toast.error('whisper.cpp: image build failed');
    load();
  };

  const removeImage = async () => {
    const yes = await confirm({
      title: 'Remove the whisper.cpp image?',
      body: 'Deletes the void-whisper:local Docker image. Downloaded models stay in data/speech/models.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!yes) return;
    setRemoving(true);
    await apiJson('/api/speech/install', { method: 'DELETE' }).then(
      () => toast.success('whisper.cpp image removed'),
      err => toast.error(`Could not remove the image: ${err.message}`)
    );
    setRemoving(false);
    load();
  };

  if (error) {
    return (
      <p className="text-sm text-text-secondary" data-testid="speech-error">
        Dictation settings could not be loaded: {error}
      </p>
    );
  }
  if (!speech || !settings) {
    return (
      <div className="flex items-center gap-2 text-text-secondary">
        <Spinner size={16} inline />
        Loading dictation...
      </div>
    );
  }

  const native = settings.mode === 'native';
  const [tone, label] = programPill(speech);
  const chosenModel = speech.models.find(m => m.id === speech.details.model);
  const imagePresent = !!speech.details.image?.present;
  const multilingual = chosenModel && !chosenModel.english;

  return (
    <section className="space-y-2" data-testid="speech-section">
      <h3 className="text-sm font-semibold text-text-primary">Dictation</h3>
      <p className="text-sm text-text-secondary">
        Speech to text for the mic in Chat, on this machine: the browser records, Void Server turns
        the recording into text with whisper.cpp and keeps nothing. Without it, dictation uses the
        browser, which in most browsers means the browser vendor&apos;s cloud.
      </p>
      <div className="card space-y-3" data-testid="speech-card">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[16rem] flex-1 space-y-1">
            <div className="font-medium text-text-primary">
              whisper.cpp <span className="text-xs text-text-secondary">speech to text</span>
            </div>
            <div className="text-xs text-text-secondary">
              {speech.license} ·{' '}
              {native ? 'your own install' : 'a Docker image built on this machine'}
              {' · '}
              <a
                href={speech.source}
                target="_blank"
                rel="noreferrer"
                className="underline inline-flex items-center gap-0.5"
              >
                source code
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            </div>
            <div
              className={`text-xs ${speech.available ? 'text-success' : 'text-warning'}`}
              data-testid="speech-reason"
            >
              {speech.available ? 'Ready: the mic in Chat uses it.' : speech.reason}
            </div>
          </div>
          <Pill tone={tone} data-testid="speech-pill">
            {label}
          </Pill>
          {!native && (
            <div className="flex gap-2">
              {speech.state !== 'installed' && speech.details.docker === 'up' && (
                <button
                  type="button"
                  onClick={runBuild}
                  disabled={build.running || removing}
                  className="btn btn-primary text-xs py-1 px-3 flex items-center gap-1 touch-target"
                  data-testid="speech-build"
                >
                  {build.running ? <Spinner size={12} inline /> : <Download className="w-3 h-3" />}
                  {imagePresent ? 'Build again' : 'Build image'}
                </button>
              )}
              {build.running && (
                <button
                  type="button"
                  onClick={build.cancel}
                  className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
                >
                  <X className="w-3 h-3" />
                  Cancel
                </button>
              )}
              {imagePresent && !build.running && (
                <button
                  type="button"
                  onClick={removeImage}
                  disabled={removing}
                  className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
                  data-testid="speech-remove-image"
                >
                  {removing ? <Spinner size={12} inline /> : <Trash2 className="w-3 h-3" />}
                  Remove
                </button>
              )}
            </div>
          )}
        </div>

        <StreamLog
          lines={build.lines}
          running={build.running}
          error={build.error}
          testId="speech-build-log"
        />

        <fieldset className="space-y-1" disabled={saving}>
          <legend className="text-xs text-text-tertiary mb-1">Transcribe in</legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {MODES.map(mode => (
              <label
                key={mode.id}
                className={`flex items-start gap-2 p-2 rounded border cursor-pointer touch-target ${
                  settings.mode === mode.id ? 'border-primary bg-primary/10' : 'border-border'
                }`}
              >
                <input
                  type="radio"
                  name="speech-mode"
                  value={mode.id}
                  checked={settings.mode === mode.id}
                  onChange={() => chooseMode(mode.id)}
                  className="mt-1"
                  data-testid={`speech-mode-${mode.id}`}
                />
                <span className="text-sm text-text-primary">
                  {mode.label}
                  <span className="block text-xs text-text-secondary">{mode.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {native && (
          <div className="space-y-2">
            <p className="text-xs text-warning flex items-start gap-1">
              <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" aria-hidden="true" />
              <span>{NATIVE_WARNING}</span>
            </p>
            <label htmlFor="speech-whisper-path" className="block text-xs text-text-tertiary">
              whisper-cli path (optional; found on PATH otherwise)
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="speech-whisper-path"
                value={path}
                onChange={e => setPath(e.target.value)}
                placeholder="/opt/homebrew/bin/whisper-cli"
                spellCheck={false}
                className={`${inputClass} font-mono flex-1 min-w-[12rem]`}
                data-testid="speech-whisper-path"
              />
              <button
                type="button"
                onClick={() => save({ whisper: path.trim() })}
                disabled={saving || path === (settings.whisper || '')}
                className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
                data-testid="speech-whisper-path-save"
              >
                {saving ? <Spinner size={12} inline /> : <Save className="w-3 h-3" />}
                Save path
              </button>
            </div>
          </div>
        )}

        <div>
          <div className="text-xs text-text-tertiary mb-1">
            Model (pinned files from the whisper.cpp model repository, checked against their
            SHA-256)
          </div>
          <ul data-testid="speech-models">
            {speech.models.map(model => (
              <ModelRow
                key={model.id}
                model={model}
                chosen={model.id === speech.details.model}
                busy={saving}
                onChoose={id => save({ model: id }, 'Dictation model chosen')}
                onChanged={load}
              />
            ))}
          </ul>
        </div>

        {multilingual && (
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="speech-language" className="block text-xs text-text-tertiary mb-1">
                Language (auto, or a code such as en, de, fr)
              </label>
              <input
                id="speech-language"
                value={language}
                onChange={e => setLanguage(e.target.value.trim().toLowerCase())}
                spellCheck={false}
                className={`${inputClass} font-mono w-32`}
                data-testid="speech-language"
              />
            </div>
            <button
              type="button"
              onClick={() => save({ language })}
              disabled={saving || language === settings.language}
              className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
              data-testid="speech-language-save"
            >
              <Save className="w-3 h-3" />
              Save language
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
