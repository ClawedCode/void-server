import React, { useEffect, useRef, useState } from 'react';
import { Server, Download, Play, Square, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { sendJson, errorMessage } from './api';
import useSseAction from './useSseAction';
import { Pill, StreamLog, ConfirmButton, inputClass } from './ui';

const STATE_PILLS = {
  ready: ['success', 'Ready'],
  loading: ['warning', 'Loading'],
  stopped: ['warning', 'Stopped'],
  'not-installed': ['muted', 'Not installed'],
  unsupported: ['muted', 'Unsupported on this machine'],
  external: ['error', 'Port in use by another process'],
};

const formatContext = n => (n >= 1000000 ? '1M' : `${n / 1024}K`) + ' tokens';
const formatGb = bytes => `${Math.round(bytes / 1024 ** 3)} GB`;

const SplashCard = ({ status, onChanged }) => {
  const { settings = {} } = status;
  const [model, setModel] = useState(settings.model);
  const [context, setContext] = useState(settings.context ?? status.recommendedContext);
  const [port, setPort] = useState(String(settings.port ?? 8001));
  const [startWithServer, setStartWithServer] = useState(!!settings.startWithServer);
  const [busy, setBusy] = useState(null);
  const install = useSseAction('/api/ai/runtimes/splash/install');
  const cancelled = useRef(false);

  // Re-sync from the server after a refresh.
  useEffect(() => {
    setModel(settings.model);
    setContext(settings.context ?? status.recommendedContext);
    setPort(String(settings.port ?? 8001));
    setStartWithServer(!!settings.startWithServer);
  }, [settings.model, settings.context, settings.port, settings.startWithServer, status.recommendedContext]);

  const [tone, label] = STATE_PILLS[status.state] || ['muted', status.state];
  const installed = !!status.installedVersion;
  const supported = status.supported !== false;
  const body = () => ({ model, context, port: Number(port), startWithServer });
  const selected = status.models.find(m => m.id === model);
  const prepared = status.preparedModels?.includes(model);
  const portValid = Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535;
  const preparedBytes = status.models
    .filter(m => status.preparedModels?.includes(m.id))
    .reduce((sum, m) => sum + m.downloadBytes, 0);
  const uninstallText = preparedBytes
    ? `Delete Splash and its downloaded models (≈${formatGb(preparedBytes)})?`
    : 'Delete Splash and any downloaded models?';
  const locked = !!busy || install.running;

  const runInstall = async () => {
    cancelled.current = false;
    const ok = await install.run(body());
    if (cancelled.current) toast('Cancelled');
    else if (ok) toast.success('Splash installed');
    else toast.error('Splash install did not finish');
    onChanged();
  };

  const act = async action => {
    setBusy(action);
    const res = await sendJson(`/api/ai/runtimes/splash/${action}`, 'POST', body());
    setBusy(null);
    if (res.success) toast.success(`Splash ${action} done`);
    else toast.error(errorMessage(res, `Splash ${action} failed`));
    onChanged();
  };

  return (
    <div className="card space-y-4" data-testid="card-splash">
      <div className="flex items-center gap-3 flex-wrap">
        <Server className="w-5 h-5 text-[var(--color-primary)]" />
        <h3 className="text-lg font-medium text-[var(--color-text-primary)]">Splash</h3>
        <Pill tone={tone} data-testid="splash-state">
          {label}
        </Pill>
        {installed && (
          <span className="text-xs text-[var(--color-text-secondary)]">v{status.installedVersion}</span>
        )}
      </div>
      <p className="text-sm text-[var(--color-text-secondary)]">
        A managed local model server. void-server installs it, runs it under PM2 and never starts it
        without a click, unless you turn on &quot;Start with void-server&quot;.
      </p>
      {!supported && (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Splash needs an Apple Silicon Mac on a supported macOS version.
        </p>
      )}

      <div className="grid sm:grid-cols-3 gap-3">
        <label className="block space-y-1 sm:col-span-3">
          <span className="text-sm text-[var(--color-text-secondary)]">Model</span>
          <select
            className={inputClass}
            value={model}
            onChange={e => setModel(e.target.value)}
            disabled={locked}
            data-testid="splash-model"
          >
            {status.models.map(m => (
              <option key={m.id} value={m.id}>
                {m.label} ({formatGb(m.downloadBytes)}) — {m.license}
              </option>
            ))}
          </select>
          {selected && (
            <span className="block text-xs text-[var(--color-text-secondary)]" data-testid="splash-license">
              License: {selected.license}
              {selected.note ? ` — ${selected.note}` : ''}
              {prepared ? ' · downloaded' : ''}
            </span>
          )}
        </label>
        <label className="block space-y-1">
          <span className="text-sm text-[var(--color-text-secondary)]">Context window</span>
          <select
            className={inputClass}
            value={context}
            onChange={e => setContext(Number(e.target.value))}
            disabled={locked}
            data-testid="splash-context"
          >
            {status.contextWindows.map(c => (
              <option key={c} value={c}>
                {formatContext(c)}
                {c === status.recommendedContext ? ' (recommended)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-sm text-[var(--color-text-secondary)]">Port</span>
          <input
            className={inputClass}
            value={port}
            onChange={e => setPort(e.target.value)}
            disabled={locked}
            inputMode="numeric"
            data-testid="splash-port"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-[var(--color-text-primary)] sm:pt-6">
          <input
            type="checkbox"
            checked={startWithServer}
            onChange={e => setStartWithServer(e.target.checked)}
            disabled={locked}
            data-testid="splash-autostart"
          />
          Start with void-server
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        {(!installed || !prepared) && supported && (
          <button
            onClick={runInstall}
            disabled={locked || !portValid}
            data-testid="splash-install"
            className="btn btn-primary flex items-center gap-2"
          >
            {install.running ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            {installed ? 'Download model' : 'Install'}
            {selected ? ` (≈${formatGb(selected.downloadBytes)})` : ''}
          </button>
        )}
        {install.running && (
          <button
            onClick={() => {
              cancelled.current = true;
              install.cancel();
            }}
            data-testid="splash-cancel"
            className="btn btn-secondary flex items-center gap-2">
            <X className="w-4 h-4" />
            Cancel
          </button>
        )}
        {installed && prepared && status.state !== 'ready' && status.state !== 'loading' && (
          <button
            onClick={() => act('start')}
            disabled={locked || !portValid || status.state === 'external'}
            data-testid="splash-start"
            className="btn btn-primary flex items-center gap-2"
          >
            {busy === 'start' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            Start
          </button>
        )}
        {status.owned && (
          <button
            onClick={() => act('stop')}
            disabled={locked}
            data-testid="splash-stop"
            className="btn btn-secondary flex items-center gap-2"
          >
            {busy === 'stop' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Square className="w-4 h-4" />}
            Stop
          </button>
        )}
        {installed && (
          <ConfirmButton
            label="Uninstall"
            confirmLabel={uninstallText}
            onConfirm={() => act('uninstall')}
            disabled={locked}
            testId="splash-uninstall"
          />
        )}
      </div>

      <StreamLog
        lines={install.lines}
        running={install.running}
        error={install.error}
        testId="splash-log"
      />
    </div>
  );
};

export default SplashCard;
