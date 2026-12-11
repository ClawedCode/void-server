// Navigation model: merges the core manifest (config/navManifest.js) with plugin nav entries and
// actions, hides items of features that are off, and produces what the sidebar and the command
// palette render. Pure functions (no React, no DOM), unit-tested under Node.
import { REDIRECTS } from '../config/navManifest.js';
import { isEmptyBadge } from './navBadges.js';

const alwaysOn = () => true;
const slug = text => String(text).toLowerCase().replace(/\s+/g, '-');

// Test ids as the sidebar has always had them
const linkTestId = label => `nav-link-${slug(label)}`;
const sectionTestId = label => `nav-section-${slug(label)}`;
const childTestId = path => `nav-link-${path.replace(/\//g, '-').substring(1)}`;

// Icons for plugin sections that group several plugins under one navSection name
const SECTION_ICONS = { clawed: 'cat', audio: 'music', media: 'video' };

const pluginLabel = plugin => {
  const navConfig = plugin.navConfig || {};
  return (
    plugin.navTitle || navConfig.navTitle || plugin.name?.replace('void-plugin-', '') || 'Plugin'
  );
};

// Plugin nav entries as manifest items (group 'main'), following the plugin's manifest `nav`:
// nav.items make a section with one child each; otherwise the plugin is a link on its own, or a child
// of a section named by navSection (several plugins may share one).
const pluginNavItems = (plugins = []) => {
  const items = [];
  const grouped = new Map();
  for (const plugin of plugins) {
    const navConfig = plugin.navConfig || {};
    const navSection = plugin.navSection !== undefined ? plugin.navSection : navConfig.navSection;
    const id = `plugin:${plugin.name}`;
    const label = pluginLabel(plugin);
    const icon = plugin.navIcon || navConfig.navIcon || 'box';

    if (Array.isArray(plugin.navItems) && plugin.navItems.length > 0) {
      items.push({
        id,
        label,
        icon,
        group: 'main',
        keywords: [],
        children: plugin.navItems.map(item => ({
          id: `${id}:${item.path || ''}`,
          label: item.title,
          path: plugin.mountPath + (item.path || ''),
          icon: item.icon || 'box',
          keywords: [],
        })),
      });
      continue;
    }

    const link = { id, label, path: plugin.mountPath, icon, keywords: [] };
    if (navSection === null || navSection === '' || navSection === undefined) {
      items.push({ ...link, group: 'main' });
    } else {
      if (!grouped.has(navSection)) grouped.set(navSection, []);
      grouped.get(navSection).push(link);
    }
  }
  for (const [name, children] of grouped) {
    items.push({
      id: `plugin-section:${name}`,
      label: name,
      icon: SECTION_ICONS[name.toLowerCase()] || 'box',
      group: 'main',
      keywords: [],
      children,
    });
  }
  return items;
};

// Drops items (and children) whose feature is off, and sections left without children.
const visibleItems = (items = [], isEnabled = alwaysOn) =>
  items
    .filter(item => !item.feature || isEnabled(item.feature))
    .map(item =>
      item.children
        ? { ...item, children: item.children.filter(c => !c.feature || isEnabled(c.feature)) }
        : item
    )
    .filter(item => item.path !== undefined || item.children?.length);

// The badge map (live counts) wins over a static manifest badge, even to hide it.
const badgeFor = (item, badges) => {
  const value = Object.prototype.hasOwnProperty.call(badges, item.id)
    ? badges[item.id]
    : item.badge;
  return isEmptyBadge(value) ? null : value;
};

const toEntry = (item, accent, badges) => {
  if (item.path !== undefined) {
    return {
      kind: 'link',
      id: item.id,
      label: item.label,
      path: item.path,
      icon: item.icon,
      testId: item.testId || linkTestId(item.label),
      accent,
      badge: badgeFor(item, badges),
    };
  }
  const children = item.children.map(child => ({
    id: child.id,
    label: child.label,
    path: child.path,
    icon: child.icon || 'box',
    testId: child.testId || childTestId(child.path),
    badge: badgeFor(child, badges),
  }));
  return {
    kind: 'section',
    id: item.id,
    label: item.label,
    icon: item.icon,
    testId: item.testId || sectionTestId(item.label),
    accent,
    // A collapsed section still shows that something inside wants attention
    badge: badgeFor(item, badges) ?? children.find(c => c.badge !== null)?.badge ?? null,
    children,
  };
};

/**
 * Sidebar model: `entries` are the top group and a divider, then core and plugin items sorted by label;
 * `footer` holds the footer group (Settings). `accent` is the entry's position, which picks its
 * icon color. Plugin entries are never feature-filtered.
 */
export const buildSidebar = ({
  items = [],
  plugins = [],
  isEnabled = alwaysOn,
  badges = {},
} = {}) => {
  const visible = visibleItems(items, isEnabled);
  const top = visible.filter(item => item.group === 'top');
  // Stable sort: plugin entries come first among equal labels, as they always have
  const main = [...pluginNavItems(plugins), ...visible.filter(item => item.group === 'main')].sort(
    (a, b) => a.label.localeCompare(b.label)
  );
  const ordered = top.length ? [...top, { divider: true }, ...main] : main;
  const entries = ordered.map((item, index) =>
    item.divider
      ? { kind: 'divider', id: 'divider-top', accent: index }
      : toEntry(item, index, badges)
  );
  const footer = visible
    .filter(item => item.group === 'footer')
    .map((item, index) => toEntry(item, index, badges));
  return { entries, footer };
};

const pageEntry = (item, parent) => ({
  id: item.id,
  kind: 'page',
  label: item.label,
  path: item.path,
  icon: item.icon || parent?.icon || 'box',
  keywords: [...(item.keywords || []), ...(parent?.keywords || [])],
  parent: parent?.label || null,
});

const flattenPages = items =>
  items.flatMap(item => [
    ...(item.path !== undefined ? [pageEntry(item, null)] : []),
    ...(item.children || []).map(child => pageEntry(child, item)),
  ]);

/**
 * Command palette entries: every visible page (sidebar links, palette-only sub-pages, section
 * children), plugin pages, and plugin actions ({ path } resolved under the mount path, or { event }).
 */
export const paletteEntries = ({ items = [], plugins = [], isEnabled = alwaysOn } = {}) => {
  const pages = flattenPages([...visibleItems(items, isEnabled), ...pluginNavItems(plugins)]);
  const actions = plugins.flatMap(plugin =>
    (plugin.actions || []).map(action => ({
      id: `action:${plugin.name}:${action.id}`,
      kind: 'action',
      label: action.label,
      icon: 'zap',
      keywords: action.keywords || [],
      parent: pluginLabel(plugin),
      plugin: plugin.name,
      actionId: action.id,
      ...(action.path !== undefined && { path: plugin.mountPath + action.path }),
      ...(action.event && { event: action.event }),
    }))
  );
  return [...pages, ...actions];
};

const underPath = (pathname, path) => pathname === path || pathname.startsWith(`${path}/`);

// The feature a page belongs to (so a turned-off feature's page can say so), or null.
export const featureForPath = (items, pathname) => {
  for (const item of items) {
    if (!item.feature) continue;
    const paths = [item.path, ...(item.children || []).map(c => c.path)].filter(Boolean);
    if (paths.some(p => p !== '/' && underPath(pathname, p.split('?')[0]))) return item.feature;
  }
  return null;
};

// Where an old path lives now (query kept), or null when it has not moved.
export const resolveRedirect = (pathname, search = '', redirects = REDIRECTS) => {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const match = redirects.find(r => r.from === normalized);
  return match ? `${match.to}${search}` : null;
};

// `g <letter>` targets for the keyboard shortcuts: pages (and sub-pages) with a manifest `shortcut`
// letter whose feature is on. [{ keys: 'g m', path: '/memories', label: 'Memories' }]
export const navShortcuts = (items, isEnabled = alwaysOn) =>
  visibleItems(items, isEnabled)
    .flatMap(item => [item, ...(item.children || [])])
    .filter(item => item.shortcut && item.path !== undefined)
    .map(item => ({ keys: `g ${item.shortcut}`, path: item.path, label: item.label }));
