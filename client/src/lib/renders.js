// Renders page helpers: form options, the request body built from the form, live-update merging and
// the quality summary. Plain functions, unit-tested under Node.

export const KIND_OPTIONS = [
  {
    value: 'glsl',
    label: 'GLSL shader',
    description: 'mainImage() or main() with iTime, iResolution',
  },
  { value: 'canvas', label: 'Canvas 2D', description: 'render(ctx, { width, height, t, random })' },
  {
    value: 'three',
    label: 'three.js',
    description: 'setup({ THREE }) returns { scene, camera, update }',
  },
];

export const FORMAT_OPTIONS = [
  { value: 'mp4', label: 'MP4 (H.264)' },
  { value: 'webm', label: 'WebM (VP9)' },
  { value: 'gif', label: 'GIF' },
  { value: 'png', label: 'PNG (one frame)' },
];

export const AUDIO_FORMATS = ['mp4', 'webm'];
export const ACTIVE_STATUSES = ['queued', 'rendering', 'encoding'];

export const DEFAULT_FORM = {
  kind: 'canvas',
  code: '',
  width: '480',
  height: '270',
  fps: '30',
  durationSec: '4',
  atSec: '0',
  format: 'mp4',
  seed: '1',
  audio: '',
};

const toNumber = value => (String(value).trim() === '' ? undefined : Number(value));

// Form state (strings) -> POST /api/media/renders body. The server validates everything.
export const buildRenderRequest = form => {
  const body = {
    kind: form.kind,
    code: form.code,
    width: toNumber(form.width),
    height: toNumber(form.height),
    fps: toNumber(form.fps),
    format: form.format,
    seed: toNumber(form.seed),
  };
  if (form.format === 'png') body.atSec = toNumber(form.atSec);
  else body.durationSec = toNumber(form.durationSec);
  if (AUDIO_FORMATS.includes(form.format) && form.audio.trim()) body.audio = form.audio.trim();
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
};

// Applies a media-render:progress event ({ id, deleted } or a render) to the list, newest first
export const mergeRenderEvent = (list, payload) => {
  if (!payload?.id) return list;
  if (payload.deleted) return list.filter(r => r.id !== payload.id);
  if (!list.some(r => r.id === payload.id)) return [payload, ...list];
  return list.map(r => (r.id === payload.id ? { ...r, ...payload } : r));
};

// -> { score, flashSafe, issues: [string] } for a finished video, or null
export const qualitySummary = render => {
  const quality = render?.quality;
  if (!quality) return null;
  const issues = [];
  if (quality.flash && !quality.flash.passed) {
    const w = quality.flash.worstWindow;
    const when = w ? ` between ${w.startSec}s and ${w.endSec}s` : '';
    issues.push(
      `Flashes up to ${quality.flash.maxFlashesPerSecond} times a second${when}: unsafe for photosensitive viewers`
    );
  }
  for (const issue of quality.sequence?.issues || []) issues.push(issue.message);
  for (const issue of quality.score?.issues || []) issues.push(issue);
  return { score: quality.score?.score ?? null, flashSafe: render.flashSafe, issues };
};

export const formatBytes = bytes => {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
