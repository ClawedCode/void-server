import React from 'react';
import { Link, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, Play, Pause, Square, RotateCcw, MonitorPlay } from 'lucide-react';
import { apiJson } from '../../utils/api';
import { useWalkthroughSession, totalSteps } from './useWalkthroughSession';

const ACTIVE = ['booting', 'running', 'paused'];

const WalkthroughAdminPage = () => {
  const { sessionId } = useParams();
  const { session, scenario, error, update } = useWalkthroughSession(sessionId);

  const act = async action => {
    const result = await apiJson(`/api/walkthroughs/sessions/${sessionId}/${action}`, {
      method: 'POST',
    }).catch(err => ({ error: err.message }));
    if (result.error) return toast.error(result.error);
    update(result.session);
  };

  if (error) return <div className="text-[var(--color-error)]">{error}</div>;
  if (!session || !scenario)
    return <div className="text-[var(--color-text-secondary)]">Loading...</div>;

  const total = totalSteps(scenario);
  const percent = total ? Math.min(100, Math.round((session.completedSteps / total) * 100)) : 0;
  const phase = scenario.phases[session.currentPhase];
  const step = phase?.steps[session.currentStep];
  const streamUrl = `/walkthroughs/${sessionId}/stream`;

  return (
    <div className="space-y-6 max-w-3xl">
      <Link
        to="/walkthroughs"
        className="inline-flex items-center gap-1 text-[var(--color-text-secondary)]"
      >
        <ArrowLeft className="w-4 h-4" /> Walkthroughs
      </Link>

      <div>
        <h1 className="text-2xl font-bold text-[var(--color-text-primary)]">{scenario.name}</h1>
        <div className="text-sm text-[var(--color-text-secondary)] font-mono">{session.id}</div>
      </div>

      <div className="card space-y-3">
        <div className="flex items-center justify-between">
          <span
            data-testid="session-status"
            className="text-lg font-semibold text-[var(--color-primary)]"
          >
            {session.status}
          </span>
          <span className="text-sm text-[var(--color-text-secondary)]">
            {session.loop && (
              <span data-testid="session-run">
                Loop · run {session.run || 1} · {session.loopPauseSec || 0} s between runs ·{' '}
              </span>
            )}
            {session.completedSteps}/{total} steps
          </span>
        </div>
        <div className="h-2 rounded bg-[var(--color-border)] overflow-hidden">
          <div
            className="h-full bg-[var(--color-primary)] transition-all"
            style={{ width: `${percent}%` }}
          />
        </div>
        {phase && (
          <div className="text-sm text-[var(--color-text-secondary)]">
            Phase {session.currentPhase + 1}: {phase.name}
            {step
              ? ` · step ${session.currentStep + 1}${step.description ? ` - ${step.description}` : ''}`
              : ''}
          </div>
        )}
        {session.error && (
          <div className="text-sm text-[var(--color-error)] break-words">{session.error}</div>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {session.status === 'created' && (
          <a
            className="btn btn-primary flex items-center gap-2"
            href={streamUrl}
            target="_blank"
            rel="noreferrer"
          >
            <Play className="w-4 h-4" /> Start (open stream)
          </a>
        )}
        {session.status === 'paused' && (
          <button className="btn btn-primary flex items-center gap-2" onClick={() => act('start')}>
            <Play className="w-4 h-4" /> Resume
          </button>
        )}
        {session.status === 'running' && (
          <button className="btn btn-warning flex items-center gap-2" onClick={() => act('pause')}>
            <Pause className="w-4 h-4" /> Pause
          </button>
        )}
        {ACTIVE.includes(session.status) && (
          <button className="btn btn-danger flex items-center gap-2" onClick={() => act('stop')}>
            <Square className="w-4 h-4" /> Stop
          </button>
        )}
        {!ACTIVE.includes(session.status) && session.status !== 'created' && (
          <button
            className="btn btn-secondary flex items-center gap-2"
            onClick={() => act('reset')}
          >
            <RotateCcw className="w-4 h-4" /> Reset
          </button>
        )}
        <a
          className="btn btn-secondary flex items-center gap-2"
          href={streamUrl}
          target="_blank"
          rel="noreferrer"
        >
          <MonitorPlay className="w-4 h-4" /> Open stream
        </a>
      </div>
    </div>
  );
};

export default WalkthroughAdminPage;
