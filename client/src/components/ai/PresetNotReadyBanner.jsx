import { Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Copy, Download, KeyRound, Play, RefreshCw, Settings } from 'lucide-react';
import toast from 'react-hot-toast';
import { getJson, sendJson, errorMessage } from './api';
import { fixLabel } from './presetFilters';
import { copyText } from '../../utils/clipboard';
import { lazyWithReload } from '../../lib/lazyWithReload';
import { Spinner } from '../ui';

// The terminal pulls in xterm (~330 KB), so it loads only when a sign-in is started.
const SigninTerminalModal = lazyWithReload(() => import('./SigninTerminalModal'));

const SETTINGS = '/settings/ai';

// Explains a PRESET_NOT_READY / NO_PRESET_ASSIGNED failure and offers the one click that fixes it.
// Props: the failed response body ({ code, error, fix, presetId }); onFixed runs after a fix succeeds.
const PresetNotReadyBanner = ({ code, error, fix, presetId, onFixed, onRetry }) => {
  const [busy, setBusy] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [startHint, setStartHint] = useState('');

  // Ollama can't be started by void-server: show its hint from the runtimes status instead of a button.
  const ollamaStart = fix?.kind === 'startRuntime' && fix.runtime === 'ollama';
  useEffect(() => {
    if (!ollamaStart) return;
    getJson('/api/ai/runtimes').then(data => setStartHint(data.ollama?.startHint || ''));
  }, [ollamaStart]);

  const startRuntime = async () => {
    setBusy(true);
    const data = await sendJson(
      `/api/ai/runtimes/${encodeURIComponent(fix.runtime)}/start`,
      'POST'
    );
    setBusy(false);
    if (data.success) {
      toast.success('Started');
      setFixed(true);
    } else if (data.code === 'JOB_BUSY') {
      toast.error('Another install or start is running \u2014 try again when it finishes');
    } else {
      toast.error(errorMessage(data, 'Could not start the runtime'));
    }
  };

  const copyHint = () => copyText(startHint, { success: 'Copied' });

  const retry = () => {
    onFixed?.();
    onRetry?.();
  };

  const btn = 'btn btn-primary text-sm flex items-center gap-2';
  const renderAction = () => {
    if (code === 'NO_PRESET_ASSIGNED' || !fix || fix.kind === 'openSettings') {
      return (
        <Link to={`${SETTINGS}?view=setup`} className={btn} data-testid="fix-open-settings">
          <Settings size={14} />
          {fixLabel(fix)}
        </Link>
      );
    }
    if (fix.kind === 'startRuntime' && !ollamaStart) {
      return (
        <button
          onClick={startRuntime}
          disabled={busy}
          className={btn}
          data-testid="fix-start-runtime"
        >
          {busy ? <Spinner size={14} inline /> : <Play size={14} />}
          {fixLabel(fix)}
        </button>
      );
    }
    if (ollamaStart) {
      return (
        <div className="space-y-2">
          {startHint && (
            <div className="flex items-center gap-2">
              <code className="text-xs px-2 py-1 rounded bg-background border border-border text-text-primary">
                {startHint}
              </code>
              <button
                onClick={copyHint}
                className="btn btn-secondary text-xs flex items-center gap-1"
                title="Copy"
              >
                <Copy size={12} />
                Copy
              </button>
            </div>
          )}
          <Link to={`${SETTINGS}?view=runtimes`} className={btn} data-testid="fix-open-runtimes">
            <Settings size={14} />
            Open runtimes
          </Link>
        </div>
      );
    }
    if (fix.kind === 'installPackage') {
      return (
        <Link to={`${SETTINGS}?view=software`} className={btn} data-testid="fix-install-package">
          <Download size={14} />
          {fixLabel(fix)}
        </Link>
      );
    }
    if (fix.kind === 'signIn') {
      return (
        <button onClick={() => setTerminal(true)} className={btn} data-testid="fix-sign-in">
          <KeyRound size={14} />
          {fixLabel(fix)}
        </button>
      );
    }
    return null;
  };

  if (fixed) {
    return (
      <div
        className="p-3 rounded-lg border border-border bg-surface flex items-center gap-3"
        data-testid="preset-fixed-banner"
      >
        <p className="text-sm text-text-primary flex-1">Fixed. Send your message again.</p>
        <button
          onClick={retry}
          className="btn btn-primary text-sm flex items-center gap-2"
          data-testid="fix-retry"
        >
          <RefreshCw size={14} />
          Retry
        </button>
      </div>
    );
  }

  return (
    <div
      className="p-3 rounded-lg border bg-surface"
      style={{ borderColor: 'var(--color-warning)' }}
      data-testid="preset-not-ready-banner"
      role="alert"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle
          className="w-5 h-5 flex-shrink-0 mt-0.5"
          style={{ color: 'var(--color-warning)' }}
        />
        <div className="flex-1 space-y-2">
          <p className="text-sm text-text-primary">{error}</p>
          {presetId && <p className="text-xs text-text-secondary">Preset: {presetId}</p>}
          {renderAction()}
        </div>
      </div>
      {terminal && (
        <Suspense fallback={null}>
          <SigninTerminalModal
            packageId={fix.package}
            label={fix.package}
            onClose={() => {
              setTerminal(false);
              onFixed?.();
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

export default PresetNotReadyBanner;
