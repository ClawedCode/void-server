// Command palette behaviour that needs no React: which rows to list for a query, what choosing an
// entry does, and the keyboard shortcut. Entries come from paletteEntries() in lib/nav.js.
import { searchEntries } from './fuzzy.js';
import { recentEntries } from './recents.js';

// Plugin actions with an `event` are announced with this DOM event on window; the detail is
// { plugin, action, event }. A plugin page listens for its own plugin name.
export const PLUGIN_ACTION_EVENT = 'void:plugin-action';
const DEFAULT_LIMIT = 50;

/**
 * Rows to show: [{ entry, group }]. With no query: recent entries ('Recent'), then every other page
 * ('Pages') and action ('Actions'). With a query: ranked matches, ungrouped (group null).
 */
export const paletteResults = ({ query, entries, recentIds = [], limit = DEFAULT_LIMIT }) => {
  if (String(query ?? '').trim()) {
    return searchEntries(query, entries)
      .slice(0, limit)
      .map(entry => ({ entry, group: null }));
  }
  const recent = recentEntries(recentIds, entries);
  const recentSet = new Set(recent.map(entry => entry.id));
  const rest = entries.filter(entry => !recentSet.has(entry.id));
  return [
    ...recent.map(entry => ({ entry, group: 'Recent' })),
    ...rest.filter(entry => entry.kind !== 'action').map(entry => ({ entry, group: 'Pages' })),
    ...rest.filter(entry => entry.kind === 'action').map(entry => ({ entry, group: 'Actions' })),
  ];
};

// Navigates to the entry's path and/or announces its plugin action event.
export const runEntry = (entry, { navigate, dispatch }) => {
  if (entry.path !== undefined) navigate(entry.path);
  if (entry.event) {
    dispatch(PLUGIN_ACTION_EVENT, {
      plugin: entry.plugin,
      action: entry.actionId,
      event: entry.event,
    });
  }
};

export const isPaletteShortcut = event =>
  String(event.key).toLowerCase() === 'k' &&
  Boolean(event.metaKey || event.ctrlKey) &&
  !event.shiftKey &&
  !event.altKey;

// '⌘K' on Apple platforms, 'Ctrl+K' elsewhere (the shortcut accepts either modifier everywhere).
const currentPlatform = () =>
  typeof navigator === 'undefined'
    ? ''
    : navigator.userAgentData?.platform || navigator.platform || '';

export const paletteShortcutLabel = (platform = currentPlatform()) =>
  /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl+K';
