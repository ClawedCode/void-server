// Dashboard widget registry and layout (pure; unit-tested under Node).
//
// The registry is every widget that can show: core widgets (config/dashboardWidgets.js) and the widgets of
// loaded, enabled plugins (GET /api/plugins loadedPlugins[].widgets), keyed core:<id> / <plugin name>:<id>.
// The saved layout (GET /api/dashboard/layout) is the owner's order, sizes and hidden widgets. mergeLayout
// turns both into the list the dashboard renders: saved entries for widgets in the registry, in their saved
// order, then registry widgets the layout does not mention yet (new ones) at their default size.

export const WIDGET_SIZES = ['sm', 'md', 'lg'];
// Mirrors MAX_WIDGETS in server/services/dashboard-layout.js
export const MAX_LAYOUT_WIDGETS = 100;

const isSize = size => WIDGET_SIZES.includes(size);

const coreEntry = widget => ({
  key: `core:${widget.id}`,
  source: 'core',
  id: widget.id,
  title: widget.title,
  defaultSize: widget.defaultSize,
  description: widget.description || '',
});

const pluginEntry = (plugin, widget) => ({
  key: `${plugin.name}:${widget.id}`,
  source: 'plugin',
  id: widget.id,
  title: widget.title,
  defaultSize: widget.defaultSize,
  description: widget.description || '',
  plugin,
  component: widget.component,
});

/** Core widgets first, then each plugin's in the order plugins loaded. */
export const buildRegistry = (coreWidgets, plugins = []) => [
  ...coreWidgets.map(coreEntry),
  ...plugins.flatMap(plugin =>
    (Array.isArray(plugin.widgets) ? plugin.widgets : []).map(widget => pluginEntry(plugin, widget))
  ),
];

// Well-formed saved entries, first of each key
const savedEntries = saved => {
  const seen = new Set();
  return (Array.isArray(saved?.widgets) ? saved.widgets : []).filter(entry => {
    if (!entry || typeof entry.key !== 'string' || seen.has(entry.key)) return false;
    seen.add(entry.key);
    return true;
  });
};

/** [{ key, size, hidden, widget }]: saved order for known widgets, then new widgets. */
export const mergeLayout = (saved, registry) => {
  const byKey = new Map(registry.map(widget => [widget.key, widget]));
  const placed = savedEntries(saved)
    .filter(entry => byKey.has(entry.key))
    .map(entry => {
      const widget = byKey.get(entry.key);
      return {
        key: entry.key,
        size: isSize(entry.size) ? entry.size : widget.defaultSize,
        hidden: entry.hidden === true,
        widget,
      };
    });
  const placedKeys = new Set(placed.map(item => item.key));
  const added = registry
    .filter(widget => !placedKeys.has(widget.key))
    .map(widget => ({ key: widget.key, size: widget.defaultSize, hidden: false, widget }));
  return [...placed, ...added];
};

export const visibleItems = items => items.filter(item => !item.hidden);

/** The list with the item at `from` moved to index `to`; the same list when either is out of range. */
export const moveItem = (items, from, to) => {
  const inRange = i => Number.isInteger(i) && i >= 0 && i < items.length;
  if (!inRange(from) || !inRange(to) || from === to) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
};

/** The list with one item's size and/or hidden changed; the same list for an invalid size. */
export const updateItem = (items, key, { size, hidden } = {}) => {
  if (size !== undefined && !isSize(size)) return items;
  return items.map(item =>
    item.key === key
      ? { ...item, ...(size !== undefined && { size }), ...(hidden !== undefined && { hidden }) }
      : item
  );
};

/**
 * PUT body for the layout: the edited items in order, then saved entries for widgets not loaded now (a
 * disabled plugin's), so they keep their settings when it comes back. Capped like the server.
 */
export const toSavedLayout = (items, saved) => {
  const known = new Set(items.map(item => item.key));
  const kept = savedEntries(saved)
    .filter(entry => !known.has(entry.key) && isSize(entry.size))
    .map(({ key, size, hidden }) => ({ key, size, hidden: hidden === true }));
  return {
    widgets: [...items.map(({ key, size, hidden }) => ({ key, size, hidden })), ...kept].slice(
      0,
      MAX_LAYOUT_WIDGETS
    ),
  };
};
