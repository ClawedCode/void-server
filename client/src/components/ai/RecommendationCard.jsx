import React, { useState } from 'react';
import {
  Sparkles,
  Check,
  Circle,
  Lock,
  AlertTriangle,
  Copy,
  ArrowRight,
  RefreshCw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { sendJson, errorMessage } from './api';

const OS_NAMES = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };

const machineLine = caps => {
  if (!caps) return null;
  const os = OS_NAMES[caps.platform] || caps.platform;
  const parts = [caps.chip, caps.totalMemoryGb ? `${caps.totalMemoryGb} GB RAM` : null];
  parts.push(caps.macosVersion ? `${os} ${caps.macosVersion}` : os);
  return parts.filter(Boolean).join(' · ');
};

// "Claude Code · Splash · Inkling 2 Mini" -> "Claude Code → Splash → Inkling 2 Mini"
const chainOf = rec => rec.presetName.split(' · ').join(' → ');

// Where a step's button leads. `null` means the Apply button handles it.
const targetView = action => {
  switch (action?.kind) {
    case 'installPackage':
    case 'signIn':
      return 'software';
    case 'startRuntime':
    case 'installRuntime':
    case 'pullModel':
      return 'runtimes';
    default:
      return null;
  }
};

const ACTION_LABELS = {
  installPackage: 'Install',
  signIn: 'Sign in',
  startRuntime: 'Start',
  installRuntime: 'Install',
  pullModel: 'Download model',
};

const StepIcon = ({ state }) => {
  if (state === 'ok') return <Check className="w-4 h-4 text-[var(--color-success)]" />;
  if (state === 'blocked') return <Lock className="w-4 h-4 text-[var(--color-text-secondary)]" />;
  return <Circle className="w-4 h-4 text-[var(--color-warning)]" />;
};

const copyHint = async hint => {
  const copied = await Promise.resolve(navigator.clipboard?.writeText(hint)).then(
    () => !!navigator.clipboard,
    () => false
  );
  if (copied) toast.success('Copied');
  else toast.error('Copy failed — select the text manually');
};

const RecommendationCard = ({ system, onNavigate, onApplied }) => {
  const { caps, recommendation: rec, steps = [], docker } = system;
  const [applying, setApplying] = useState(false);

  const applyStep = steps.find(
    s => (s.id === 'preset' || s.id === 'assign') && s.action?.kind === 'applyRecommendation'
  );
  const allDone = steps.every(s => s.state === 'ok');

  const apply = async () => {
    setApplying(true);
    const data = await sendJson('/api/ai/recommendation/apply', 'POST');
    setApplying(false);
    if (data.success) {
      toast.success(`Applied ${rec.presetName}`);
      onApplied();
    } else {
      toast.error(errorMessage(data, 'Could not apply the recommendation'));
    }
  };

  return (
    <div className="card space-y-4" data-testid="card-recommendation">
      <div className="flex items-start gap-3">
        <Sparkles className="w-5 h-5 text-[var(--color-primary)] mt-0.5" />
        <div className="min-w-0">
          <h3 className="text-lg font-medium text-[var(--color-text-primary)]">
            Recommended setup
          </h3>
          {machineLine(caps) && (
            <p
              className="text-xs text-[var(--color-text-secondary)]"
              data-testid="recommendation-machine"
            >
              {machineLine(caps)}
            </p>
          )}
        </div>
      </div>

      <div
        className="text-xl font-semibold text-[var(--color-text-primary)]"
        data-testid="recommendation-chain"
      >
        {chainOf(rec)}
      </div>
      <p className="text-sm text-[var(--color-text-secondary)]">{rec.reason}</p>
      {rec.warning && (
        <p className="text-sm flex items-center gap-2 text-[var(--color-warning)]">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {rec.warning}
        </p>
      )}
      {docker && (
        <p className="text-xs text-[var(--color-text-secondary)]">
          Running in Docker: installs and runtime control are not available here, so only direct
          presets work.
        </p>
      )}

      <ul className="space-y-2" data-testid="setup-steps">
        {steps.map(s => {
          const view = targetView(s.action);
          const hint = s.action?.kind === 'startRuntime' ? s.action.hint : null;
          const label = ACTION_LABELS[s.action?.kind];
          return (
            <li
              key={s.id}
              data-testid={`setup-step-${s.id}`}
              data-state={s.state}
              className="flex flex-wrap items-center gap-3 p-2 rounded-lg bg-[var(--color-background)] border border-[var(--color-border)]"
            >
              <StepIcon state={s.state} />
              <span
                className={`flex-1 text-sm ${
                  s.state === 'ok'
                    ? 'text-[var(--color-text-secondary)]'
                    : 'text-[var(--color-text-primary)]'
                }`}
              >
                {s.label}
              </span>
              {s.state !== 'ok' && hint && (
                <span className="flex items-center gap-2 max-w-full">
                  <code className="text-xs font-mono px-2 py-1 rounded bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text-primary)] truncate select-all">
                    {hint}
                  </code>
                  <button
                    onClick={() => copyHint(hint)}
                    className="btn btn-secondary text-xs py-1 px-2 flex items-center gap-1"
                    title="Copy"
                  >
                    <Copy className="w-3 h-3" />
                    Copy
                  </button>
                </span>
              )}
              {s.state !== 'ok' && !hint && view && label && (
                <button
                  onClick={() => onNavigate(view)}
                  disabled={s.state === 'blocked'}
                  className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1"
                >
                  {label}
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {applyStep && (
        <div className="space-y-2">
          <button
            onClick={apply}
            disabled={applying}
            data-testid="apply-recommendation"
            className="btn btn-primary flex items-center gap-2"
          >
            {applying && <RefreshCw className="w-4 h-4 animate-spin" />}
            Apply recommended setup
          </button>
          <p className="text-xs text-[var(--color-text-secondary)]">
            This creates the &quot;{rec.presetId}&quot; and &quot;ollama-embed&quot; presets, and
            overwrites existing presets with those ids, then assigns chat and embeddings.
          </p>
        </div>
      )}
      {allDone && (
        <p className="text-sm text-[var(--color-success)] flex items-center gap-2">
          <Check className="w-4 h-4" />
          Everything in the recommended setup is ready.
        </p>
      )}
    </div>
  );
};

export default RecommendationCard;
