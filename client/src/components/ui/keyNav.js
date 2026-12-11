// Roving-index keyboard handling shared by Tabs, CustomSelect and MultiSelect. Pure functions:
// each returns the index to move to, or null when the key isn't handled.

// Step from `from` by `dir` (+1/-1) to the next enabled index; wraps when asked.
const step = (from, dir, count, isDisabled, wrap) => {
  let i = from;
  for (let n = 0; n < count; n++) {
    i += dir;
    if (wrap) i = (i + count) % count;
    else if (i < 0 || i >= count) return from;
    if (!isDisabled(i)) return i;
  }
  return from;
};

const first = (count, isDisabled) => step(-1, 1, count, isDisabled, false);
const last = (count, isDisabled) => step(count, -1, count, isDisabled, false);

// Tablist: arrows along the orientation move and wrap; Home/End jump to the ends.
export const nextTabIndex = (
  key,
  current,
  count,
  { orientation = 'horizontal', isDisabled = () => false } = {}
) => {
  if (count <= 0) return null;
  const [prevKey, nextKey] =
    orientation === 'vertical' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
  if (key === nextKey) return step(current, 1, count, isDisabled, true);
  if (key === prevKey) return step(current, -1, count, isDisabled, true);
  if (key === 'Home') return first(count, isDisabled);
  if (key === 'End') return last(count, isDisabled);
  return null;
};

// Listbox: Up/Down move without wrapping (from the ends when nothing is active); Home/End jump.
export const nextOptionIndex = (key, current, count, { isDisabled = () => false } = {}) => {
  if (count <= 0) return null;
  if (key === 'ArrowDown')
    return current < 0 ? first(count, isDisabled) : step(current, 1, count, isDisabled, false);
  if (key === 'ArrowUp')
    return current < 0 ? last(count, isDisabled) : step(current, -1, count, isDisabled, false);
  if (key === 'Home') return first(count, isDisabled);
  if (key === 'End') return last(count, isDisabled);
  return null;
};

// Typeahead: the next label (after `current`, wrapping) that starts with `text`, case-insensitive.
export const typeaheadIndex = (labels, text, current) => {
  const needle = String(text).toLowerCase();
  if (!needle) return null;
  for (let n = 1; n <= labels.length; n++) {
    const i = (current + n + labels.length) % labels.length;
    if (String(labels[i]).toLowerCase().startsWith(needle)) return i;
  }
  return null;
};
