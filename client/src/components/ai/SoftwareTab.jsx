import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Download, ArrowUpCircle, LogIn, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { getJson } from './api';
import useSseAction from './useSseAction';
import { Pill, StreamLog, UnavailableNotice } from './ui';
import { Spinner } from '../ui';
import { lazyWithReload } from '../../lib/lazyWithReload';
import AudioEnginesSection from './AudioEnginesSection';
import SpeechSection from './SpeechSection';

// Loaded on demand: the terminal pulls in xterm
const SigninTerminalModal = lazyWithReload(() => import('./SigninTerminalModal'));

const STATE_PILLS = {
  current: ['success', 'Up to date'],
  update: ['warning', 'Update available'],
  missing: ['muted', 'Not installed'],
  unsupported: ['muted', 'Not available here'],
  unknown: ['muted', 'Installed'],
};

// One row owns its own SSE action so each package streams its own log.
const SoftwareRow = ({ item, canSignIn, busyId, setBusyId, onChanged, onSignIn }) => {
  const installSse = useSseAction(`/api/ai/software/${item.id}/install`);
  const updateSse = useSseAction(`/api/ai/software/${item.id}/update`);
  const [tone, label] = STATE_PILLS[item.state] || ['muted', item.state];
  const locked = !!busyId;
  const [lastAction, setLastAction] = useState('install');
  const cancelled = useRef(false);
  const sse = lastAction === 'update' ? updateSse : installSse;

  const go = async (name, hook) => {
    setBusyId(item.id);
    setLastAction(name);
    cancelled.current = false;
    const ok = await hook.run({});
    setBusyId(null);
    if (cancelled.current) toast('Cancelled');
    else if (ok) toast.success(`${item.label}: ${name} done`);
    else toast.error(`${item.label}: ${name} failed`);
    onChanged();
  };

  const cancel = () => {
    cancelled.current = true;
    sse.cancel();
  };

  return (
    <li data-testid={`software-row-${item.id}`} className="card flex flex-wrap items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="font-medium text-[var(--color-text-primary)]">{item.label}</div>
        <div className="text-xs text-[var(--color-text-secondary)]">
          {item.installed ? `Installed ${item.version || '(version unknown)'}` : 'Not installed'}
          {item.latest ? ` · latest ${item.latest}` : ''}
          {item.installChannel ? ` · via ${item.installChannel}` : ''}
          {item.note ? ` · ${item.note}` : ''}
        </div>
        {item.blockedReason && (
          <div className="text-xs text-[var(--color-text-secondary)]">{item.blockedReason}</div>
        )}
      </div>
      <Pill tone={tone} data-testid={`software-pill-${item.id}`}>
        {label}
      </Pill>
      <div className="flex gap-2">
        {!item.installed && item.installable && (
          <button
            onClick={() => go('install', installSse)}
            disabled={locked}
            data-testid={`software-install-${item.id}`}
            className="btn btn-primary text-xs py-1 px-3 flex items-center gap-1"
          >
            {installSse.running ? <Spinner size={12} inline /> : <Download className="w-3 h-3" />}
            Install
          </button>
        )}
        {item.installed && item.updatable && item.state === 'update' && (
          <button
            onClick={() => go('update', updateSse)}
            disabled={locked}
            data-testid={`software-update-${item.id}`}
            className="btn btn-primary text-xs py-1 px-3 flex items-center gap-1"
          >
            {updateSse.running ? (
              <Spinner size={12} inline />
            ) : (
              <ArrowUpCircle className="w-3 h-3" />
            )}
            Update
          </button>
        )}
        {sse.running && (
          <button
            onClick={cancel}
            data-testid={`software-cancel-${item.id}`}
            className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1"
          >
            <X className="w-3 h-3" />
            Cancel
          </button>
        )}
        {item.installed && canSignIn && (
          <button
            onClick={() => onSignIn(item)}
            disabled={locked}
            data-testid={`software-signin-${item.id}`}
            className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1"
          >
            <LogIn className="w-3 h-3" />
            Sign in
          </button>
        )}
      </div>
      <div className="w-full">
        <StreamLog
          lines={sse.lines}
          running={sse.running}
          error={sse.error}
          testId={`software-log-${item.id}`}
        />
      </div>
    </li>
  );
};

const SoftwareTab = () => {
  const [data, setData] = useState(null);
  const [signable, setSignable] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [terminal, setTerminal] = useState(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const [sw, cat] = await Promise.all([getJson('/api/ai/software'), getJson('/api/ai/catalog')]);
    if (!mountedRef.current) return;
    setSignable((cat.packages || []).filter(p => p.signIn).map(p => p.id));
    setData(sw);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Audio engines and dictation install into the data directory or Docker, so they are offered in Docker too
  const withEngines = content => (
    <div className="space-y-6">
      {content}
      <AudioEnginesSection />
      <SpeechSection />
    </div>
  );

  if (!data) {
    return withEngines(
      <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
        <Spinner size={16} inline />
        Loading software...
      </div>
    );
  }
  if (data.available === false) return withEngines(<UnavailableNotice reason={data.reason} />);
  if (!data.software) {
    return withEngines(
      <div className="card text-sm text-[var(--color-error)]">
        Could not load software. Check that void-server is running, then reload.
      </div>
    );
  }

  return withEngines(
    <div className="space-y-4" data-testid="ai-software">
      <p className="text-sm text-[var(--color-text-secondary)]">
        The command-line tools that presets can drive. Installs and updates run only when you click.
      </p>
      <ul className="space-y-2">
        {data.software.map(item => (
          <SoftwareRow
            key={item.id}
            item={item}
            canSignIn={signable.includes(item.id)}
            busyId={busyId}
            setBusyId={setBusyId}
            onChanged={refresh}
            onSignIn={setTerminal}
          />
        ))}
      </ul>
      {terminal && (
        <Suspense fallback={null}>
          <SigninTerminalModal
            packageId={terminal.id}
            label={terminal.label}
            onClose={() => setTerminal(null)}
          />
        </Suspense>
      )}
    </div>
  );
};

export default SoftwareTab;
