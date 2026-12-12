// Pure helpers of the Blender page (no React), unit-tested under node. `schema` is GET /scenes:
// { common, scenes: { id: { label, description, params } }, limits }.

const ACTIVE = ['queued', 'rendering', 'encoding', 'checking'];

const BADGES = {
  queued: 'badge badge-info',
  rendering: 'badge badge-warning',
  encoding: 'badge badge-warning',
  checking: 'badge badge-warning',
  done: 'badge badge-success',
  flagged: 'badge badge-danger',
  failed: 'badge badge-danger',
};

export const isActive = status => ACTIVE.includes(status);

export const statusBadge = status => ({ className: BADGES[status] || 'badge badge-secondary', label: status });

const specsFor = (schema, scene) => ({ ...schema.common, ...schema.scenes[scene].params });

// Form values for a scene: every parameter at its default
export const defaultValues = (schema, scene) =>
  Object.fromEntries(Object.entries(specsFor(schema, scene)).map(([name, spec]) => [name, spec.default]));

// The parameters the form shows for these values: a still has no frame rate, a video no still time, and
// toon shades only matter for the toon look
export const visibleFields = (schema, scene, values) =>
  Object.keys(specsFor(schema, scene)).filter(name => {
    if (name === 'atSec') return values.output === 'png';
    if (name === 'fps') return values.output === 'mp4';
    if (name === 'shades') return values.look === 'toon';
    return true;
  });

const typed = (spec, value) => {
  if (spec.type === 'int' || spec.type === 'number') return Number(value);
  if (spec.type === 'bool') return Boolean(value);
  return value;
};

// The form values -> the body of POST /renders, with only the visible parameters, typed
export const buildRenderRequest = (schema, scene, values) => {
  const specs = specsFor(schema, scene);
  const params = Object.fromEntries(
    visibleFields(schema, scene, values).map(name => [name, typed(specs[name], values[name])])
  );
  return { scene, params };
};

export const renderSummary = (render, schema) => {
  const { output, width, height, look, fps, durationSec } = render.params;
  const label = schema?.scenes[render.scene]?.label || render.scene;
  const motion = output === 'mp4' ? ` · ${durationSec} s at ${fps} fps` : '';
  return `${label} · ${output.toUpperCase()} ${width}×${height}${motion} · ${look}`;
};

// A progress event ({ id, status, progress }) applied to the loaded list
export const applyProgress = (renders, { id, status, progress }) =>
  renders && renders.map(render => (render.id === id ? { ...render, status, progress } : render));
