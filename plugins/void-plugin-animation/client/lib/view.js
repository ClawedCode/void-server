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

const toNumber = value => (String(value).trim() === '' ? undefined : Number(value));

// The "what to render" part of a request: a skill with params, seed and profile, or imported HTML
export const sourceBody = ({ mode, skillId, params, seed, profile, html, width, height }) => {
  const body =
    mode === 'import'
      ? { html, seed: toNumber(seed) }
      : { skillId, params, seed: toNumber(seed), profile: profile || undefined };
  body.width = toNumber(width);
  body.height = toNumber(height);
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
};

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

// -> { enabled, reason } for Approve
export const approveView = creation => {
  if (!['rendered', 'rejected'].includes(creation.status)) {
    return { enabled: false, reason: creation.status === 'rendering' ? 'Still rendering' : `Already ${creation.status}` };
  }
  if (creation.quality?.flashSafe === false) return { enabled: false, reason: 'Fails the flash check' };
  if (creation.quality?.flashSafe !== true) return { enabled: false, reason: 'Quality checks did not run' };
  return { enabled: true, reason: 'Approve this creation' };
};

export const anyRendering = creations => creations.some(c => c.status === 'rendering');
