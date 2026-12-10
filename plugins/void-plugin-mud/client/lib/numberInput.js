// Number parsing for inputs that keep the typed text as a draft

const parse = (text, integer) => {
  if (String(text).trim() === '') return null;
  const value = Number(text);
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value))) return null;
  return value;
};

// Value to commit while typing: only a complete number inside [min, max], else null
export const parseInRange = (text, min, max, { integer = false } = {}) => {
  const value = parse(text, integer);
  return value !== null && value >= min && value <= max ? value : null;
};

// Value to commit when editing ends: the typed number clamped to [min, max], or `fallback` when not a number
export const clampOr = (text, min, max, fallback, { integer = false } = {}) => {
  const value = parse(text, integer);
  if (value === null) return fallback;
  return Math.max(min, Math.min(max, value));
};
