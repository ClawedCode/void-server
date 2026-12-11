// Plain helpers for the notification bell and panel (no React), so they run under node in unit tests.

export const PRIORITIES = ['low', 'normal', 'high', 'critical'];

// Theme classes per priority: badge is a filled pill, text colours an icon or label, dot a marker.
export const PRIORITY_TONES = {
  low: {
    label: 'Low',
    badge: 'bg-text-tertiary text-background',
    text: 'text-text-tertiary',
    dot: 'bg-text-tertiary',
  },
  normal: { label: 'Normal', badge: 'bg-info text-background', text: 'text-info', dot: 'bg-info' },
  high: {
    label: 'High',
    badge: 'bg-warning text-background',
    text: 'text-warning',
    dot: 'bg-warning',
  },
  critical: {
    label: 'Critical',
    badge: 'bg-error text-background',
    text: 'text-error',
    dot: 'bg-error',
  },
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const timeOf = value => Date.parse(value || '') || 0;
const activity = item => timeOf(item.updatedAt || item.createdAt);

// The most urgent priority with unread items, or null when nothing is unread.
export const highestPriority = counts => {
  if (!counts) return null;
  return [...PRIORITIES].reverse().find(priority => counts[priority] > 0) || null;
};

export const badgeLabel = unread => (!unread ? '' : unread > 99 ? '99+' : String(unread));

export const formatCount = count => (count > 1 ? `×${count}` : '');

// Accessible name for the bell button.
export const bellLabel = counts => {
  const unread = counts?.unread || 0;
  if (!unread) return 'Notifications, none unread';
  const critical = counts.critical ? `, ${counts.critical} critical` : '';
  return `Notifications, ${unread} unread${critical}`;
};

export const relativeTime = (iso, now = Date.now()) => {
  const at = Date.parse(iso || '');
  if (Number.isNaN(at)) return '';
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
  if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)}d ago`;
  return new Date(at).toLocaleDateString();
};

// Newest activity first (a repeat moves an item up), ties broken by creation time.
export const sortNotifications = items =>
  [...items].sort((a, b) => activity(b) - activity(a) || timeOf(b.createdAt) - timeOf(a.createdAt));

const startOfDay = ms => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

// Sorted items in Today / Yesterday / Earlier groups by the viewer's local day; empty groups omitted.
export const groupNotifications = (items, now = Date.now()) => {
  const today = startOfDay(now);
  const yesterday = startOfDay(today - 1);
  const groups = [
    { id: 'today', label: 'Today', items: [] },
    { id: 'yesterday', label: 'Yesterday', items: [] },
    { id: 'earlier', label: 'Earlier', items: [] },
  ];
  for (const item of sortNotifications(items)) {
    const at = activity(item);
    const index = at >= today ? 0 : at >= yesterday ? 1 : 2;
    groups[index].items.push(item);
  }
  return groups.filter(group => group.items.length);
};

// The list with item added or replaced (by id) and re-sorted; a dismissed item leaves the list.
export const mergeNotification = (items, item) => {
  if (!item?.id) return items;
  const rest = items.filter(existing => existing.id !== item.id);
  return item.dismissed ? rest : sortNotifications([item, ...rest]);
};

// A change event deserves a toast only when it brings a new high or critical item.
export const shouldToast = payload =>
  payload?.reason === 'added' && ['high', 'critical'].includes(payload.item?.priority);

// Same rule as the server: one leading "/", not "//" or "/\", no whitespace, backslash or control chars.
// eslint-disable-next-line no-control-regex
const LINK_PATTERN = /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/;
export const isInAppLink = link =>
  typeof link === 'string' && link.length <= 500 && LINK_PATTERN.test(link);
