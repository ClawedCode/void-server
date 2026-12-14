import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, AudioLines, Play, Square, Trash2, Upload } from 'lucide-react';
import { CopyButton, EmptyState, LoadError, Spinner, confirm } from '../ui';
import { apiJson } from '../../utils/api';
import { formatBytes, formatDate } from '../../utils/format';
import { useOwnerObjectUrl } from '../../hooks/useOwnerObjectUrl';
import { useAudioEngines } from '../../hooks/useAudioEngines';
import { INSTALL_PATH, engineProblem } from '../../lib/audioEngines.js';
import { SAMPLE_EXTENSIONS, sampleNameFor, sampleSnippet } from '../../lib/sampleFiles.js';

const API = '/api/audio/samples';
const fileUrl = sample =>
  `${API}/${encodeURIComponent(sample.name)}?v=${encodeURIComponent(sample.modifiedAt)}`;
const ACCEPT = SAMPLE_EXTENSIONS.map(ext => `.${ext}`).join(',');

// The file, fetched with the owner credential and played through an object URL
const SamplePlayer = ({ sample }) => {
  const url = useOwnerObjectUrl(fileUrl(sample), { failure: 'Could not load the sample' });
  if (!url) return <Spinner size="sm" />;
  return (
    <audio
      controls
      autoPlay
      src={url}
      className="w-full max-w-md"
      data-testid={`sample-audio-${sample.name}`}
    >
      <track kind="captions" />
    </audio>
  );
};

const TrackLinks = ({ usedBy }) =>
  usedBy.map((track, i) => (
    <span key={track.id}>
      {i > 0 && ', '}
      <Link
        to={`/audio/library/${encodeURIComponent(track.id)}`}
        className="font-mono underline break-all"
      >
        {track.id}
      </Link>
    </span>
  ));

const SampleRow = ({ sample, playing, onPlay, onDelete, deleting }) => (
  <li
    className="p-3 border border-[var(--color-border)] rounded-lg bg-[var(--color-surface)] space-y-2"
    data-testid={`sample-${sample.name}`}
  >
    <div className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="font-mono text-sm text-[var(--color-text-primary)] break-all">
          {sample.name}
        </div>
        <div className="text-xs text-[var(--color-text-tertiary)]">
          {sample.type ? sample.type.toUpperCase() : 'Unknown type'} &bull;{' '}
          {formatBytes(sample.size)} &bull; {formatDate(sample.modifiedAt, { style: 'date' })}
        </div>
      </div>
      <div className="flex items-center gap-1">
        {sample.usable && (
          <button
            type="button"
            onClick={onPlay}
            className="touch-target p-2 rounded text-[var(--color-text-secondary)] hover:text-[var(--color-primary)]"
            title={playing ? 'Stop' : 'Listen'}
            aria-label={playing ? `Stop ${sample.name}` : `Listen to ${sample.name}`}
            data-testid={`sample-play-${sample.name}`}
          >
            {playing ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          </button>
        )}
        {sample.usable && (
          <CopyButton
            text={sampleSnippet(sample.name)}
            size="md"
            label="Copy the line that loads it in a Strudel track"
            success="Copied: paste it into a Strudel track"
            className="touch-target"
            testId={`sample-copy-${sample.name}`}
          />
        )}
        <button
          type="button"
          onClick={onDelete}
          disabled={deleting}
          className="touch-target p-2 rounded text-[var(--color-text-secondary)] hover:text-error disabled:opacity-50"
          title="Delete"
          aria-label={`Delete ${sample.name}`}
          data-testid={`sample-delete-${sample.name}`}
        >
          {deleting ? <Spinner size="sm" inline /> : <Trash2 className="w-4 h-4" />}
        </button>
      </div>
    </div>
    {sample.usable ? (
      <code className="block text-xs text-[var(--color-text-secondary)] break-all">
        &apos;{sample.ref}&apos;
      </code>
    ) : (
      <p className="text-xs text-warning flex items-start gap-1">
        <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" aria-hidden="true" />
        <span>Tracks cannot use this file: {sample.problem}</span>
      </p>
    )}
    <p
      className="text-xs text-[var(--color-text-tertiary)]"
      data-testid={`sample-used-${sample.name}`}
    >
      {sample.usedBy.length ? (
        <>
          Used by <TrackLinks usedBy={sample.usedBy} />
        </>
      ) : (
        'Not used by any track'
      )}
    </p>
    {playing && <SamplePlayer sample={sample} />}
  </li>
);

/**
 * SampleLibrary - the sample files Strudel tracks can use (data/audio/samples): upload, list with the tracks
 * that use each, listen, copy the line that loads one, delete (asking first, and naming the tracks when
 * some use it). See docs/MEDIA.md "Samples".
 */
export default function SampleLibrary() {
  const [state, setState] = useState({ samples: null, limits: null, error: null });
  const [uploading, setUploading] = useState(0);
  const [playing, setPlaying] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const inputRef = useRef(null);
  const { engines } = useAudioEngines();
  const strudelMissing = engineProblem(engines, 'strudel');

  const load = useCallback(async () => {
    const next = await apiJson(API).then(
      body => ({ samples: body.samples, limits: body.limits, error: null }),
      error => ({ samples: null, limits: null, error })
    );
    setState(next);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const upload = async files => {
    const list = [...files];
    if (!list.length) return;
    setUploading(list.length);
    for (const file of list) {
      const name = sampleNameFor(file.name);
      if (!name) {
        toast.error(`${file.name}: not an audio file name (${SAMPLE_EXTENSIONS.join(', ')})`);
      } else {
        await apiJson(`${API}/${encodeURIComponent(name)}`, { method: 'PUT', body: file }).then(
          () =>
            toast.success(
              name === file.name ? `Uploaded ${name}` : `Uploaded ${file.name} as ${name}`
            ),
          err => toast.error(`${file.name}: ${err.message}`)
        );
      }
      setUploading(n => n - 1);
    }
    await load();
  };

  const remove = async sample => {
    const inUse = sample.usedBy.length;
    const ok = await confirm({
      title: `Delete ${sample.name}?`,
      body: inUse ? (
        <>
          {inUse === 1 ? 'This track uses it' : `These ${inUse} tracks use it`}:{' '}
          <span className="font-mono break-all">
            {sample.usedBy.map(track => track.id).join(', ')}
          </span>
          . {inUse === 1 ? 'It' : 'They'} will fail {inUse === 1 ? 'its' : 'their'} checks
          (&ldquo;sample-missing&rdquo;) until a file of this name is back.
        </>
      ) : (
        'No track uses it. The file is removed from data/audio/samples.'
      ),
      confirmLabel: inUse ? 'Delete anyway' : 'Delete',
      danger: true,
    });
    if (!ok) return;
    setDeleting(sample.name);
    const force = inUse ? '?force=true' : '';
    await apiJson(`${API}/${encodeURIComponent(sample.name)}${force}`, { method: 'DELETE' }).then(
      () => {
        toast.success(`Deleted ${sample.name}`);
        if (playing === sample.name) setPlaying(null);
      },
      err => toast.error(err.message)
    );
    setDeleting(null);
    await load();
  };

  const { samples, limits, error } = state;
  const maxMiB = limits ? Math.round(limits.maxFileBytes / 1024 / 1024) : null;

  return (
    <div className="space-y-4" data-testid="sample-library">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-2xl space-y-1">
          <h2 className="text-lg font-bold text-[var(--color-text-primary)]">Samples</h2>
          <p className="text-sm text-[var(--color-text-secondary)]">
            Sound files your Strudel tracks can play, written as{' '}
            <code className="break-all">&apos;samples/&lt;file&gt;&apos;</code>. They stay on this
            server and travel with the page when a track plays or renders.
          </p>
          <p className="text-xs text-[var(--color-text-tertiary)]">
            {SAMPLE_EXTENSIONS.map(ext => ext.toUpperCase()).join(', ')}
            {maxMiB ? `, up to ${maxMiB} MiB each` : ''}. A name is never replaced: to change what
            tracks hear, delete the file first.
          </p>
          {strudelMissing && (
            <p className="text-xs text-warning" data-testid="sample-strudel-missing">
              {strudelMissing}. Samples are kept; tracks play them once Strudel is installed.{' '}
              <Link to={INSTALL_PATH} className="underline">
                Open Software settings
              </Link>
            </p>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          multiple
          className="hidden"
          onChange={e => {
            upload(e.target.files);
            e.target.value = '';
          }}
          data-testid="sample-upload-input"
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading > 0}
          className="btn btn-primary flex items-center gap-2 whitespace-nowrap"
          data-testid="sample-upload"
        >
          {uploading > 0 ? <Spinner size="sm" inline /> : <Upload className="w-4 h-4" />}
          {uploading > 0 ? `Uploading ${uploading}...` : 'Upload samples'}
        </button>
      </div>

      {error ? (
        <LoadError title="Could not load the samples" error={error} onRetry={load} />
      ) : !samples ? (
        <Spinner center />
      ) : samples.length === 0 ? (
        <EmptyState
          icon={AudioLines}
          title="No samples yet"
          hint={
            <>
              Upload a sound, then load it in a Strudel track with{' '}
              <code className="break-all">
                samples(&#123; kick: &apos;samples/kick.wav&apos; &#125;)
              </code>{' '}
              and play it with <code>s(&quot;kick&quot;)</code>.
            </>
          }
          testId="sample-empty"
        />
      ) : (
        <ul className="grid grid-cols-1 gap-2" data-testid="sample-list">
          {samples.map(sample => (
            <SampleRow
              key={sample.name}
              sample={sample}
              playing={playing === sample.name}
              onPlay={() => setPlaying(p => (p === sample.name ? null : sample.name))}
              onDelete={() => remove(sample)}
              deleting={deleting === sample.name}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
