import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AudioWaveform, CheckCircle, AlertTriangle } from 'lucide-react';
import { ProgressBar, Spinner } from '../ui';
import {
  INSTALL_PATH,
  engineEntry,
  engineLabel,
  engineOf,
  engineProblem,
  nativeRefusal,
} from '../../lib/audioEngines.js';
import { SandboxNote } from './TrackEditor';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import { useOwnerObjectUrl } from '../../hooks/useOwnerObjectUrl';
import { apiJson } from '../../utils/api';

const ACTIVE = ['queued', 'rendering', 'encoding'];

const formatDb = value => (value === null || value === undefined ? '–' : `${value.toFixed(1)} dB`);

// The rendered WAV, fetched with the owner credential and played through an object URL
// (an <audio src> to the API could not send the Authorization header).
// ?v= refetches after a new render of the same track.
const RenderedAudio = ({ trackId, version }) => {
  const url = useOwnerObjectUrl(
    `/api/audio/library/${encodeURIComponent(trackId)}/audio?v=${encodeURIComponent(version ?? '')}`,
    { failure: 'Could not load the rendered audio' }
  );

  if (!url) return <Spinner size="sm" />;
  return (
    <audio controls src={url} className="w-full" data-testid="track-render-audio">
      <track kind="captions" />
    </audio>
  );
};

const CheckResult = ({ render }) => {
  const { check } = render;
  const { stats } = check;
  return (
    <div className="space-y-2" data-testid="track-render-check">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {check.ok ? (
          <span className="badge badge-success flex items-center gap-1">
            <CheckCircle className="w-3 h-3" aria-hidden="true" />
            Checks passed
          </span>
        ) : (
          <span className="badge badge-warning flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
            {check.issues.length} issue{check.issues.length === 1 ? '' : 's'}
          </span>
        )}
        <span className="text-xs text-text-tertiary">
          {stats.durationSec}s &bull; {stats.sampleRate} Hz &bull;{' '}
          {stats.channels === 1 ? 'mono' : 'stereo'} &bull; peak {formatDb(stats.peakDbfs)} &bull;
          loudness {formatDb(stats.loudnessDb)}
          {render.engine && (
            <>
              {' '}
              &bull; {engineLabel(render.engine)}
              {render.engineVersion ? ` ${render.engineVersion}` : ''}
            </>
          )}
          {/* Audio-only tracks (saved by a plugin) were never rendered here */}
          {typeof render.renderMs === 'number' && (
            <> &bull; rendered in {(render.renderMs / 1000).toFixed(1)}s</>
          )}
        </span>
      </div>
      {check.issues.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-text-secondary space-y-1">
          {check.issues.map(issue => (
            <li key={`${issue.code}-${issue.message}`}>{issue.message}</li>
          ))}
        </ul>
      )}
      {/* What the engine noticed while rendering (SuperCollider: events past the end, a short render) */}
      {render.warnings?.length > 0 && (
        <ul
          className="list-disc pl-5 text-xs text-[var(--color-warning)] space-y-1"
          data-testid="track-render-warnings"
        >
          {render.warnings.map(warning => (
            <li key={`${warning.code}-${warning.message}`}>{warning.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
};

// Why the track cannot be rendered here, with a way to fix it when the engine can be installed
const EngineMissing = ({ engines, engine }) => {
  const entry = engineEntry(engines, engine);
  return (
    <p className="text-xs text-warning" data-testid="track-render-engine-missing">
      {engineProblem(engines, engine)}
      {entry.state && (
        <>
          {' '}
          <Link to={INSTALL_PATH} className="underline">
            Open Software settings
          </Link>
        </>
      )}
    </p>
  );
};

/**
 * TrackRender - renders the track's code offline to a WAV on the server with the track's engine (progress
 * over the socket; a reconnect re-reads the job), then shows the audio checks and a player. onRendered()
 * reloads the track so its `render` metadata (and the Analysis panel) pick up the new file. `engines` is
 * the engine list (null while loading). See docs/MEDIA.md.
 */
export default function TrackRender({ track, onRendered, engines = null }) {
  const [job, setJob] = useState(null);
  const [starting, setStarting] = useState(false);
  const trackId = track.id;
  const active = ACTIVE.includes(job?.status);
  const wasActive = useRef(false);

  // A job update from the socket or a fetch. A render seen running that ends (the socket's 'done', or
  // a fetch finding no job) reloads the track once; a job that had already ended is only shown.
  const finish = useCallback(
    next => {
      setJob(next);
      if (wasActive.current && next?.status === 'failed')
        toast.error(`Render failed: ${next.error}`);
      if (wasActive.current && (!next || next.status === 'done')) {
        toast.success('Rendered to WAV');
        onRendered();
      }
      wasActive.current = ACTIVE.includes(next?.status);
    },
    [onRendered]
  );

  const loadJob = useCallback(async () => {
    const result = await apiJson(`/api/audio/library/${encodeURIComponent(trackId)}/render`).then(
      body => body.job,
      () => undefined
    );
    if (result !== undefined) finish(result);
  }, [trackId, finish]);

  useEffect(() => {
    wasActive.current = false;
    loadJob();
  }, [loadJob]);

  useSocketEvent('audio-render:progress', payload => {
    if (payload.trackId !== trackId) return;
    if (payload.status === 'done' || payload.status === 'failed') finish(payload);
    else {
      wasActive.current = true;
      setJob(payload);
    }
  });
  // Progress missed while the socket was down: read the job again on reconnect
  useSocketEvent('connect', loadJob);

  const start = async () => {
    setStarting(true);
    const result = await apiJson(`/api/audio/library/${encodeURIComponent(trackId)}/render`, {
      method: 'POST',
      body: {},
    }).then(
      body => ({ body }),
      error => ({ error })
    );
    setStarting(false);
    if (result.error) {
      toast.error(`Could not render: ${result.error.message}`);
      return;
    }
    wasActive.current = true;
    setJob(current =>
      ACTIVE.includes(current?.status) ? current : { status: 'queued', progress: 0 }
    );
  };

  const percent = Math.round((job?.progress || 0) * 100);
  const { render } = track;
  const engine = engineOf(track);
  const entry = engineEntry(engines, engine);
  const missing = engineProblem(engines, engine);
  // Native SuperCollider and code it will not run: said once the engine itself is there
  const refused = missing ? null : nativeRefusal(entry, track);
  const problem = missing || refused;

  return (
    <div
      className="p-4 border border-[var(--color-border)] rounded-lg bg-[var(--color-surface)] space-y-3"
      data-testid="track-render"
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium text-[var(--color-text-secondary)] flex items-center gap-2">
          <AudioWaveform className="w-4 h-4" aria-hidden="true" />
          Rendered audio
        </h4>
        {track.audioCode && (
          <button
            type="button"
            onClick={start}
            disabled={starting || active || !!problem}
            title={problem || undefined}
            className="btn btn-secondary btn-sm"
            data-testid="track-render-button"
          >
            {active ? `Rendering ${percent}%` : render ? 'Render again' : 'Render to WAV'}
          </button>
        )}
      </div>
      {active && (
        <ProgressBar
          value={percent}
          label={`Render ${job.status}`}
          testId="track-render-progress"
        />
      )}
      <SandboxNote entry={entry} />
      {refused && !active && (
        <p className="text-xs text-warning" data-testid="track-render-native-refused">
          {refused}
        </p>
      )}
      {missing && !active && <EngineMissing engines={engines} engine={engine} />}
      {job?.status === 'failed' && (
        <p className="text-xs text-error font-mono whitespace-pre-wrap break-words">{job.error}</p>
      )}
      {render ? (
        <>
          <RenderedAudio trackId={trackId} version={render.renderedAt} />
          <CheckResult render={render} />
        </>
      ) : (
        <p className="text-xs text-[var(--color-text-tertiary)]">
          Renders the {engineLabel(engine)} code offline to a WAV next to the track, checks it for
          silence, clipping and DC offset, and makes it available to the Analysis panel.
        </p>
      )}
    </div>
  );
}
