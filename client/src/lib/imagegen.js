// Form logic for image generation (pages/ImagesPage.jsx and Settings › Images), kept plain so it is unit-tested
// under Node. Fields come from the adapter's paramSpec (GET /api/imagegen/adapters), so a parameter the adapter does
// not support never shows. Form values are strings; '' means "use the default" (the owner's, then the adapter's).

export const PARAM_LABELS = {
  negativePrompt: 'Negative prompt',
  width: 'Width',
  height: 'Height',
  steps: 'Steps',
  guidance: 'Guidance (CFG)',
  seed: 'Seed',
  count: 'Images',
  strength: 'Strength',
  initImage: 'Start image',
};

const FIELD_ORDER = ['width', 'height', 'steps', 'guidance', 'seed', 'count', 'strength'];

// Numeric fields of the adapter, in display order: [{ name, label, rule }]. With a fixed size list (sizes) the
// width and height fields are replaced by one { name: 'size', options } select.
export const numericFields = adapter => {
  const spec = adapter?.paramSpec || {};
  const fields = FIELD_ORDER.filter(name => spec[name]).map(name => ({
    name,
    label: PARAM_LABELS[name],
    rule: spec[name],
  }));
  if (!adapter?.sizes) return fields;
  const size = { name: 'size', label: 'Size', options: adapter.sizes };
  return [size, ...fields.filter(f => f.name !== 'width' && f.name !== 'height')];
};

export const supports = (adapter, name) => Boolean(adapter?.paramSpec?.[name]);

// The placeholder shown for an empty field: the owner's default, else the adapter's, else "random" for a seed.
export const placeholderFor = (adapter, name) => {
  const own = adapter?.defaults?.[name];
  if (own !== undefined) return String(own);
  const rule = adapter?.paramSpec?.[name];
  if (rule?.random) return 'random';
  return rule?.default === undefined ? '' : String(rule.default);
};

const sizeOf = (values, adapter) => {
  const width = values.width ?? adapter.defaults?.width ?? adapter.paramSpec.width.default;
  const height = values.height ?? adapter.defaults?.height ?? adapter.paramSpec.height.default;
  return `${width}x${height}`;
};

// Form values -> parameters: numbers parsed, '' dropped, the size select split into width and height.
export const valuesToParams = (values, adapter) => {
  const out = {};
  const text = values.negativePrompt;
  if (supports(adapter, 'negativePrompt') && typeof text === 'string' && text.trim())
    out.negativePrompt = text;
  for (const { name } of numericFields(adapter)) {
    const raw = values[name];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    if (name === 'size') {
      const [width, height] = String(raw).split('x').map(Number);
      Object.assign(out, { width, height });
    } else {
      out[name] = Number(raw);
    }
  }
  return out;
};

// Parameters (stored defaults, a copied image) -> form values.
export const paramsToValues = (params, adapter) => {
  const values = {};
  for (const [name, value] of Object.entries(params || {})) {
    if (value === undefined || value === null) continue;
    values[name] = String(value);
  }
  if (adapter?.sizes && (params?.width || params?.height)) {
    values.size = sizeOf(params, adapter);
    delete values.width;
    delete values.height;
  }
  return values;
};

// The POST /api/imagegen/generate body. strength is only sent with a start image.
export const buildRequest = ({ adapter, prompt, values, initImage }) => {
  const params = valuesToParams(values, adapter);
  if (!initImage) delete params.strength;
  return {
    adapter: adapter.id,
    prompt: prompt.trim(),
    ...params,
    ...(initImage && supports(adapter, 'initImage') && { initImage }),
  };
};

// A stored image's sidecar -> the parameters that reproduce it (copy params / use these settings).
export const imageParams = image => ({
  adapter: image.adapter,
  prompt: image.prompt,
  ...(image.negativePrompt ? { negativePrompt: image.negativePrompt } : {}),
  ...(image.params || {}),
  ...(image.seed !== null && image.seed !== undefined ? { seed: image.seed } : {}),
});
