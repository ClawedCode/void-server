import React, { useEffect, useState } from 'react';
import { BellOff, CheckCheck, ExternalLink, Trash2, X } from 'lucide-react';
import { EmptyState, MobileDrawer, Spinner, Tabs } from '../ui';
// eslint-disable-next-line no-restricted-imports -- a clock for relative times ("5 min ago"), no requests
import { startInterval } from '../../utils/interval';
import {
  PRIORITY_TONES,
  formatCount,
  groupNotifications,
  isInAppLink,
} from '../../utils/notifications';
import { relativeTime } from '../../utils/format';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
];

function NotificationItem({ item, now, onOpen, onRead, onDismiss }) {
  const tone = PRIORITY_TONES[item.priority] || PRIORITY_TONES.normal;
  const count = formatCount(item.count);
  const when = new Date(item.updatedAt);

  return (
    <li
      className={`rounded border p-3 ${item.read ? 'border-border' : 'border-border-strong bg-surface-raised'}`}
      data-testid={`notification-item-${item.id}`}
      data-read={item.read ? 'true' : 'false'}
    >
      <div className="flex items-start gap-2">
        <span
          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.read ? 'opacity-40' : ''} ${tone.dot}`}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 font-medium text-text-primary break-words">
            {!item.read && <span className="sr-only">Unread: </span>}
            <span>{item.title}</span>
            {count && (
              <span
                className="text-xs font-mono text-text-secondary"
                aria-label={`${item.count} times`}
                data-testid={`notification-count-${item.id}`}
              >
                {count}
              </span>
            )}
          </p>
          {item.body && (
            <p className="mt-1 text-sm text-text-secondary whitespace-pre-line break-words">
              {item.body}
            </p>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-text-tertiary">
            <span className={`rounded px-1.5 font-medium ${tone.badge}`}>{tone.label}</span>
            <time dateTime={item.updatedAt} title={when.toLocaleString()}>
              {relativeTime(item.updatedAt, now, { short: true })}
            </time>
            <span className="truncate font-mono">{item.source}</span>
          </div>
          {(isInAppLink(item.link) || !item.read) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {isInAppLink(item.link) && (
                <button
                  type="button"
                  onClick={() => onOpen(item)}
                  className="btn btn-primary text-xs flex items-center gap-1"
                  data-testid={`notification-open-${item.id}`}
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  Open
                </button>
              )}
              {!item.read && (
                <button
                  type="button"
                  onClick={() => onRead(item.id)}
                  className="btn btn-secondary text-xs"
                  data-testid={`notification-read-${item.id}`}
                >
                  Mark read
                </button>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          className="shrink-0 rounded p-1.5 text-text-tertiary hover:text-text-primary hover:bg-surface-raised"
          aria-label={`Dismiss: ${item.title}`}
          data-testid={`notification-dismiss-${item.id}`}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

// Drawer listing notifications grouped by day, with All / Unread tabs and bulk actions.
function NotificationPanel({
  open,
  onClose,
  items,
  counts,
  loading,
  onOpen,
  onRead,
  onDismiss,
  onReadAll,
  onClearRead,
}) {
  const [filter, setFilter] = useState('all');
  const [now, setNow] = useState(() => Date.now());

  // Keep relative times fresh while the panel is open.
  useEffect(() => {
    if (!open) return undefined;
    setNow(Date.now());
    return startInterval(() => setNow(Date.now()), 30_000);
  }, [open]);

  const visible = filter === 'unread' ? items.filter(item => !item.read) : items;
  const groups = groupNotifications(visible, now);
  const hasRead = items.some(item => item.read);
  const tabs = FILTERS.map(f =>
    f.id === 'unread' && counts.unread ? { ...f, label: `Unread (${counts.unread})` } : f
  );

  return (
    <MobileDrawer
      open={open}
      onClose={onClose}
      title="Notifications"
      side="right"
      testId="notification-panel"
      className="sm:w-96"
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onReadAll}
            disabled={!counts.unread}
            className="btn btn-secondary text-xs flex items-center gap-1"
            data-testid="notifications-read-all"
          >
            <CheckCheck size={14} aria-hidden="true" />
            Mark all read
          </button>
          <button
            type="button"
            onClick={onClearRead}
            disabled={!hasRead}
            className="btn btn-secondary text-xs flex items-center gap-1"
            data-testid="notifications-clear-read"
          >
            <Trash2 size={14} aria-hidden="true" />
            Clear read
          </button>
        </div>

        <Tabs tabs={tabs} value={filter} onChange={setFilter} label="Filter notifications">
          {loading && !items.length ? (
            <Spinner center label="Loading notifications" />
          ) : groups.length === 0 ? (
            <EmptyState
              compact
              icon={BellOff}
              title={filter === 'unread' ? 'Nothing unread' : 'No notifications'}
              hint="Failed backups, peers asking for trust, plugin updates and new incidents show up here."
              testId="notifications-empty"
            />
          ) : (
            <div className="flex flex-col gap-4 pt-3" data-testid="notification-list">
              {groups.map(group => (
                <section key={group.id} aria-labelledby={`notification-group-${group.id}`}>
                  <h3
                    id={`notification-group-${group.id}`}
                    className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-tertiary"
                  >
                    {group.label}
                  </h3>
                  <ul className="flex flex-col gap-2">
                    {group.items.map(item => (
                      <NotificationItem
                        key={item.id}
                        item={item}
                        now={now}
                        onOpen={onOpen}
                        onRead={onRead}
                        onDismiss={onDismiss}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </Tabs>
      </div>
    </MobileDrawer>
  );
}

export default NotificationPanel;
