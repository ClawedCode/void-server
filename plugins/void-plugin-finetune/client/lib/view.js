// Pure helpers for the fine-tune page (unit-tested in tests/client-view.test.js).

export const API = '/api/finetune';

const STATES = {
  queued: { label: 'Queued', tone: 'info' },
  preparing: { label: 'Preparing', tone: 'info' },
  running: { label: 'Running', tone: 'warning' },
  succeeded: { label: 'Succeeded', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'secondary' },
  interrupted: { label: 'Interrupted', tone: 'warning' },
};

export const ACTIVE_STATES = ['queued', 'preparing', 'running'];

/** { label, className } of a job state badge. */
export const jobBadge = state => {
  const known = STATES[state];
  return { label: known?.label || String(state), className: `badge badge-${known?.tone || 'secondary'}` };
};

/** { percent (0-100 or null), label } from a job's parsed progress. */
export const progressView = progress => {
  const { step, total, loss, evalLoss, epoch } = progress || {};
  if (step === undefined && loss === undefined) return { percent: null, label: '' };
  const parts = [];
  if (step !== undefined) parts.push(total ? `Step ${step} / ${total}` : `Step ${step}`);
  if (loss !== undefined) parts.push(`loss ${loss.toFixed(4)}`);
  if (evalLoss !== undefined) parts.push(`eval loss ${evalLoss.toFixed(4)}`);
  if (epoch !== undefined) parts.push(`epoch ${epoch.toFixed(2)}`);
  const percent = step !== undefined && total ? Math.min(100, Math.round((step / total) * 100)) : null;
  return { percent, label: parts.join(' · ') };
};

const REASONS = [
  ['secret', 'Secrets (dropped)'],
  ['duplicate', 'Duplicates'],
  ['too_short', 'Too short'],
  ['too_long', 'Too long'],
];

export const REASON_LABELS = Object.fromEntries([...REASONS, ['excluded', 'Excluded by you']]);

/** Non-zero drop counts of a build, labelled, plus untrusted memories that were skipped. */
export const droppedSummary = stats => {
  if (!stats) return [];
  const rows = REASONS.map(([key, label]) => ({ key, label, count: stats.dropped?.[key] || 0 }));
  rows.push({ key: 'untrusted', label: 'Untrusted memories skipped', count: stats.untrustedSkipped || 0 });
  return rows.filter(row => row.count > 0);
};

export const formatBytes = bytes => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

// A command for the owner to copy into a terminal: arguments with anything but safe characters single-quoted
const quote = arg => (/^[A-Za-z0-9_./:=@%+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`);
export const displayCommand = args => args.map(quote).join(' ');
