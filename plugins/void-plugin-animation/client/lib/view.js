// Pure helpers for the Animation page (unit-tested in tests/client-view.test.js).

export const FORMAT_OPTIONS = [
  { value: 'mp4', label: 'MP4 (H.264)' },
  { value: 'webm', label: 'WebM (VP9)' },
  { value: 'gif', label: 'GIF' },
];

// A failed request as the page shows it: { error: { message, reasons, line, origin } } from apiJson's error
// (the server's reply is its data)
export const requestError = err => ({
  error: { message: err.message, reasons: err.data?.reasons, line: err.data?.line, origin: err.data?.origin },
});

export const DEFAULT_SETTINGS = { width: '480', height: '270', fps: '30', durationSec: '4', format: 'mp4' };

const STATUS = {
  rendering: { label: 'Rendering', badge: 'badge-info' },
  rendered: { label: 'Ready for review', badge: 'badge-warning' },
  failed: { label: 'Failed', badge: 'badge-danger' },
  approved: { label: 'Approved', badge: 'badge-success' },
  rejected: { label: 'Rejected', badge: 'badge-secondary' },
  exported: { label: 'Exported to IPFS', badge: 'badge-success' },
  cancelled: { label: 'Cancelled', badge: 'badge-secondary' },
};

export const statusView = status => STATUS[status] || { label: status, badge: 'badge-secondary' };

// Slider step for a param: its own step, 1 for ints, else about 1/100 of the range
export const paramStep = param => {
  if (param.step) return param.step;
  if (param.type === 'int') return 1;
  const raw = (param.max - param.min) / 100;
  return Number(raw.toPrecision(1));
};

export const defaultParams = skill =>
  Object.fromEntries((skill?.params || []).map(p => [p.name, p.default]));

export const randomSeed = (random = Math.random) => Math.floor(random() * 100000);

const toNumber = value => (value == null || String(value).trim() === '' ? undefined : Number(value));

// The "what to render" part of a request: a skill with params, seed, profile and the owner's edit of its
// example (code; null while unedited), or imported HTML
export const sourceBody = ({ mode, skillId, params, seed, profile, code, html, width, height }) => {
  const body =
    mode === 'import'
      ? { html, seed: toNumber(seed) }
      : { skillId, params, seed: toNumber(seed), profile: profile || undefined, code: code ?? undefined };
  body.width = toNumber(width);
  body.height = toNumber(height);
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
};

// True when the example in the editor differs from the skill's own
export const exampleEdited = (source, skill) => Boolean(skill) && source.code != null && source.code !== skill.code;

export const previewBody = (source, settings) => ({
  ...sourceBody({ ...source, width: settings.width, height: settings.height }),
  fps: toNumber(settings.fps),
});

export const createBody = (source, settings, title) => {
  const body = {
    ...sourceBody({ ...source, width: settings.width, height: settings.height }),
    fps: toNumber(settings.fps),
    durationSec: toNumber(settings.durationSec),
    format: settings.format,
    title: title && title.trim() ? title.trim() : undefined,
  };
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
};

// -> { enabled, reason } for a creation's Export button
export const exportView = (creation, ipfs) => {
  if (creation.status === 'exported') return { enabled: false, reason: `Pinned as ${creation.cid}` };
  if (creation.status !== 'approved') return { enabled: false, reason: 'Approve the creation before exporting it' };
  if (!ipfs?.available) return { enabled: false, reason: ipfs?.reason || 'IPFS status unknown' };
  return { enabled: true, reason: 'Pin the video to your IPFS node' };
};

const reviewRunning = creation => creation.review?.status === 'running';

// -> { enabled, reason } for Approve
export const approveView = creation => {
  if (reviewRunning(creation)) return { enabled: false, reason: 'An AI review is running' };
  if (!['rendered', 'rejected'].includes(creation.status)) {
    return { enabled: false, reason: creation.status === 'rendering' ? 'Still rendering' : `Already ${creation.status}` };
  }
  if (creation.quality?.flashSafe === false) return { enabled: false, reason: 'Fails the flash check' };
  if (creation.quality?.flashSafe !== true) return { enabled: false, reason: 'Quality checks did not run' };
  return { enabled: true, reason: 'Approve this creation' };
};

// True while any creation renders or has an AI review running (the list keeps refreshing)
export const anyRendering = creations => creations.some(c => c.status === 'rendering' || reviewRunning(c));

export const REVIEW_ROUNDS = [1, 2, 3, 4];

const REVIEW_STATUS = {
  running: { label: 'AI review running', badge: 'badge-info' },
  passed: { label: 'AI review passed', badge: 'badge-success' },
  failed: { label: 'AI review failed', badge: 'badge-danger' },
  cancelled: { label: 'AI review cancelled', badge: 'badge-secondary' },
  interrupted: { label: 'AI review interrupted', badge: 'badge-warning' },
};

export const reviewStatusView = review =>
  review.status === 'exhausted'
    ? { label: `Still failing after ${review.rounds} round(s)`, badge: 'badge-warning' }
    : REVIEW_STATUS[review.status] || { label: review.status, badge: 'badge-secondary' };

const STAGES = { reviewing: 'reviewing the frames', revising: 'revising the code', rendering: 'rendering the revision' };

// One line for a running review, null otherwise
export const reviewProgress = review => {
  if (review?.status !== 'running') return null;
  const stage = STAGES[review.stage] || 'working';
  return review.round ? `Round ${review.round} of ${review.rounds}: ${stage}` : stage.charAt(0).toUpperCase() + stage.slice(1);
};

// -> { enabled, reason } for the AI review button; presets is GET /review/presets (null while loading)
export const reviewView = (creation, presets) => {
  if (reviewRunning(creation)) return { enabled: false, reason: 'An AI review is already running' };
  if (creation.status === 'rendering') return { enabled: false, reason: 'Still rendering' };
  if (!['rendered', 'rejected'].includes(creation.status)) return { enabled: false, reason: `A creation that is ${creation.status} cannot be reviewed` };
  if (!presets) return { enabled: false, reason: 'Loading the AI presets' };
  if (!presets.vision.length) return { enabled: false, reason: 'No AI preset has vision; enable one in Settings › AI' };
  return { enabled: true, reason: 'Ask a vision model to review the frames and revise the code' };
};

export const reviewBody = ({ rounds, brief, reviewPreset, coderPreset }) => {
  const body = { rounds: Number(rounds), brief: brief.trim() || undefined, reviewPreset: reviewPreset || undefined, coderPreset: coderPreset || undefined };
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
};

// The versions from AI review rounds, newest first; `current` marks the one offered for approval
export const versionsView = creation =>
  [...(creation.versions || [])].reverse().map(v => ({ ...v, current: v.n === (creation.version ?? 1) }));
