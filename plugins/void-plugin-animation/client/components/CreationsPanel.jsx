import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Check, X, Trash2, UploadCloud, Play, Clapperboard, ScanEye, Square } from 'lucide-react';
import { CustomSelect, EmptyState, Spinner } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import {
  REVIEW_ROUNDS,
  approveView,
  exportView,
  reviewBody,
  reviewProgress,
  reviewStatusView,
  reviewView,
  statusView,
  versionsView,
} from '../lib/view.js';

// The selected creation's video (or one round of its AI review), fetched with the owner credential into
// an object URL (a <video src> pointing at the API could not send the Authorization header).
const Player = ({ creation, version }) => {
  const api = usePluginApi();
  const [url, setUrl] = useState(null);
  const id = creation?.id;
  const ready = Boolean(creation) && (Boolean(version) || !['rendering', 'failed'].includes(creation.status));

  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    let objectUrl = null;
    api.fetch(`/creations/${id}/file${version ? `?version=${version}` : ''}`)
      .then(res => {
        if (!res.ok) throw new Error(`Could not load the video (${res.status})`);
        return res.blob();
      })
      .then(blob => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(err => {
        if (!cancelled) toast.error(err.message);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(null);
    };
  }, [api, id, ready, version]);

  if (!creation) return null;
  if (!ready) return null;
  if (!url) return <Spinner label="Loading the video" showLabel />;
  const caption = version ? <p className="text-xs text-text-secondary">Version {version} (AI review)</p> : null;
  return creation.settings.format === 'gif' ? (
    <>
      {caption}
      <img src={url} loading="lazy" alt={creation.title} className="w-full rounded border border-border bg-background" data-testid="animation-player" />
    </>
  ) : (
    <>
      {caption}
      <video
        src={url}
        controls
        loop
        autoPlay
        muted
        playsInline
        className="w-full rounded border border-border bg-background"
        data-testid="animation-player"
      />
    </>
  );
};

const QualityLine = ({ quality }) => {
  if (!quality) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-text-secondary">
        Score <span className="text-text-primary font-semibold">{quality.score ?? '–'}</span>/100
      </span>
      {quality.flashSafe === true && <span className="badge badge-success">Flash safe</span>}
      {quality.flashSafe === false && <span className="badge badge-danger">Fails the flash check</span>}
      {quality.flashSafe === null && <span className="badge badge-warning">Not checked</span>}
    </div>
  );
};

const ROUND_OPTIONS = REVIEW_ROUNDS.map(n => ({ value: String(n), label: n === 1 ? '1 revision' : `${n} revisions` }));

// Brief, rounds and presets for a new AI review
const ReviewForm = ({ creation, presets, onStart, onClose }) => {
  const [form, setForm] = useState({ rounds: '2', brief: creation.review?.brief || '', reviewPreset: '', coderPreset: '' });
  const [busy, setBusy] = useState(false);
  const set = key => value => setForm(prev => ({ ...prev, [key]: value }));
  const start = async () => {
    setBusy(true);
    const ok = await onStart(creation, reviewBody(form));
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <div className="rounded border border-border p-3 space-y-3" data-testid="review-form">
      <p className="text-xs text-text-secondary">
        A vision model checks sampled frames against the brief and the skill&apos;s checklist. On a fail, the coder
        model revises the code and it renders again. Every round is kept; you approve the result yourself.
      </p>
      <label className="block">
        <span className="form-label">Brief</span>
        <textarea
          className="form-input w-full text-sm h-16"
          maxLength={600}
          value={form.brief}
          onChange={e => set('brief')(e.target.value)}
          placeholder="What the animation should look like, e.g. calm blue washes that slowly bleed"
          aria-label="Review brief"
          data-testid="review-brief"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <div className="flex-1 min-w-[10rem]">
          <span className="form-label">Revisions at most</span>
          <CustomSelect label="Revisions at most" options={ROUND_OPTIONS} value={form.rounds} onChange={set('rounds')} />
        </div>
        <div className="flex-1 min-w-[10rem]">
          <span className="form-label">Reviewer (vision)</span>
          <CustomSelect
            label="Reviewer preset"
            options={[{ value: '', label: 'Automatic' }, ...presets.vision.map(p => ({ value: p.id, label: p.name, description: p.chat ? 'chat preset' : undefined }))]}
            value={form.reviewPreset}
            onChange={set('reviewPreset')}
          />
        </div>
        <div className="flex-1 min-w-[10rem]">
          <span className="form-label">Coder</span>
          <CustomSelect
            label="Coder preset"
            options={[{ value: '', label: 'Chat preset' }, ...presets.coder.map(p => ({ value: p.id, label: p.name }))]}
            value={form.coderPreset}
            onChange={set('coderPreset')}
          />
        </div>
      </div>
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary btn-sm" onClick={start} disabled={busy} data-testid="review-start">
          Start review
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
};

const TextList = ({ title, items }) =>
  items?.length > 0 && (
    <div>
      <span className="text-text-tertiary">{title}</span>
      <ul className="list-disc pl-5">
        {items.map(item => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );

// One version from the review rounds: its render status, flash check and the reviewer's verdict (model text, shown as text)
const VersionRow = ({ creation, version, onPlay }) => {
  const verdict = version.verdict;
  return (
    <li className="rounded border border-border p-2 space-y-1 text-xs" data-testid={`review-version-${version.n}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-text-primary">Version {version.n}</span>
        {version.current && <span className="badge badge-info">Offered for approval</span>}
        {verdict && <span className={`badge ${verdict.pass ? 'badge-success' : 'badge-danger'}`}>{verdict.pass ? 'Pass' : 'Fail'}</span>}
        {version.status !== 'rendered' && <span className="badge badge-secondary">{statusView(version.status).label}</span>}
        {version.quality?.flashSafe === false && <span className="badge badge-danger">Fails the flash check</span>}
        {version.renderId && version.status === 'rendered' && (
          <button
            type="button"
            className="flex items-center gap-1 text-text-secondary hover:text-primary"
            onClick={() => onPlay(creation.id, version.n)}
            data-testid={`review-play-${version.n}`}
          >
            <Play className="w-3 h-3" aria-hidden="true" /> Play
          </button>
        )}
      </div>
      {verdict && <p className="text-text-secondary">{verdict.summary}</p>}
      <TextList title="Issues" items={verdict?.issues} />
      <TextList title="Fixes" items={verdict?.fixes} />
      {version.error && <p className="text-error">{version.error}</p>}
    </li>
  );
};

const ReviewPanel = ({ creation, onCancel, onPlay }) => {
  const { review } = creation;
  if (!review) return null;
  const status = reviewStatusView(review);
  const progress = reviewProgress(review);
  const versions = versionsView(creation);
  return (
    <div className="space-y-2" data-testid="review-panel">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={`badge ${status.badge}`} data-testid="review-status">
          {status.label}
        </span>
        {progress && (
          <span className="text-text-secondary flex items-center gap-1" data-testid="review-progress">
            <Spinner size="sm" label="Reviewing" /> {progress}
          </span>
        )}
        {review.status === 'running' && (
          <button type="button" className="btn btn-secondary btn-sm flex items-center gap-1" onClick={() => onCancel(creation)} data-testid="review-cancel">
            <Square className="w-3 h-3" aria-hidden="true" /> Cancel review
          </button>
        )}
      </div>
      {review.error && <p className="text-xs text-error">{review.error}</p>}
      {versions.length > 0 && (
        <ul className="space-y-1" aria-label="Versions">
          {versions.map(version => (
            <VersionRow key={version.n} creation={creation} version={version} onPlay={onPlay} />
          ))}
        </ul>
      )}
    </div>
  );
};

const CreationRow = ({ creation, selected, ipfs, presets, onSelect, onAction, onDelete, onReview, onCancelReview }) => {
  const [reviewing, setReviewing] = useState(false);
  const status = statusView(creation.status);
  const approve = approveView(creation);
  const exporting = exportView(creation, ipfs);
  const review = reviewView(creation, presets);
  const canReject = ['rendered', 'approved'].includes(creation.status) && creation.review?.status !== 'running';
  return (
    <li
      className={`rounded border p-3 space-y-2 ${selected ? 'border-primary bg-primary/5' : 'border-border'}`}
      data-testid={`creation-${creation.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="flex items-center gap-1 font-semibold text-text-primary hover:text-primary"
          onClick={() => onSelect(creation.id, null)}
          title="Play"
        >
          <Play className="w-4 h-4" aria-hidden="true" />
          {creation.title}
        </button>
        <span className={`badge ${status.badge}`} data-testid="creation-status">
          {status.label}
          {creation.status === 'rendering' && ` ${Math.round((creation.progress || 0) * 100)}%`}
        </span>
        <span className="text-xs text-text-tertiary">
          {creation.settings.width}×{creation.settings.height} · {creation.settings.durationSec}s · {creation.settings.format}
        </span>
      </div>
      <QualityLine quality={creation.quality} />
      {creation.quality?.issues?.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-text-secondary">
          {creation.quality.issues.map(issue => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {creation.error && <p className="text-xs text-error">{creation.error}</p>}
      {creation.cid && (
        <p className="text-xs text-text-secondary break-all" data-testid="creation-cid">
          CID <span className="font-mono text-text-primary">{creation.cid}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-success-outline btn-sm flex items-center gap-1"
          disabled={!approve.enabled}
          title={approve.reason}
          onClick={() => onAction(creation, 'approve')}
          data-testid="creation-approve"
        >
          <Check className="w-4 h-4" aria-hidden="true" /> Approve
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm flex items-center gap-1"
          disabled={!canReject}
          onClick={() => onAction(creation, 'reject')}
          data-testid="creation-reject"
        >
          <X className="w-4 h-4" aria-hidden="true" /> Reject
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm flex items-center gap-1"
          disabled={!exporting.enabled}
          title={exporting.reason}
          onClick={() => onAction(creation, 'export')}
          data-testid="creation-export"
        >
          <UploadCloud className="w-4 h-4" aria-hidden="true" /> Export to IPFS
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm flex items-center gap-1"
          disabled={!review.enabled}
          title={review.reason}
          onClick={() => setReviewing(open => !open)}
          data-testid="creation-review"
        >
          <ScanEye className="w-4 h-4" aria-hidden="true" /> AI review
        </button>
        <button
          type="button"
          className="btn btn-danger btn-sm flex items-center gap-1"
          onClick={() => onDelete(creation)}
          data-testid="creation-delete"
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" /> Delete
        </button>
      </div>
      {reviewing && review.enabled && <ReviewForm creation={creation} presets={presets} onStart={onReview} onClose={() => setReviewing(false)} />}
      <ReviewPanel creation={creation} onCancel={onCancelReview} onPlay={onSelect} />
      {!exporting.enabled && creation.status === 'approved' && (
        <p className="text-xs text-text-tertiary" data-testid="creation-export-reason">
          Export unavailable: {exporting.reason}
        </p>
      )}
    </li>
  );
};

export default function CreationsPanel({ creations, loading, selectedId, selectedVersion, ipfs, presets, onSelect, onAction, onDelete, onReview, onCancelReview }) {
  const selected = creations.find(c => c.id === selectedId) || null;
  return (
    <section className="card space-y-3" aria-label="Creations" data-testid="animation-creations">
      <h2 className="text-lg font-semibold text-text-primary">Creations</h2>
      <Player creation={selected} version={selectedVersion} />
      {loading && <Spinner label="Loading creations" />}
      {!loading && creations.length === 0 && (
        <EmptyState icon={Clapperboard} title="No creations yet" hint="Pick a skill, preview a frame, then render a video." compact />
      )}
      <ul className="space-y-2">
        {creations.map(creation => (
          <CreationRow
            key={creation.id}
            creation={creation}
            selected={creation.id === selectedId}
            ipfs={ipfs}
            presets={presets}
            onSelect={onSelect}
            onAction={onAction}
            onDelete={onDelete}
            onReview={onReview}
            onCancelReview={onCancelReview}
          />
        ))}
      </ul>
    </section>
  );
}
