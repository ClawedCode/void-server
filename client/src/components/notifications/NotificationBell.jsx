import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, Bell } from 'lucide-react';
import { useWebSocket } from '../../contexts/WebSocketContext';
import { confirm } from '../ui';
import { apiJson } from '../../utils/api';
import {
  PRIORITY_TONES,
  badgeLabel,
  bellLabel,
  highestPriority,
  isInAppLink,
  mergeNotification,
  shouldToast,
} from '../../utils/notifications';
import NotificationPanel from './NotificationPanel';

const EMPTY_COUNTS = { unread: 0, low: 0, normal: 0, high: 0, critical: 0 };
const API = '/api/notifications';

const toastFor = item => {
  const id = `notification-${item.id}`;
  if (item.priority === 'critical') return toast.error(item.title, { id, duration: 8000 });
  return toast(item.title, {
    id,
    duration: 6000,
    icon: <AlertTriangle size={18} className="text-warning" aria-hidden="true" />,
  });
};

// Header bell: unread badge coloured by the most urgent unread priority, live over Socket.IO, and a
// drawer with the notifications. New high and critical items also raise a toast.
function NotificationBell() {
  const navigate = useNavigate();
  const { on, off, connectionStatus } = useWebSocket();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [counts, setCounts] = useState(EMPTY_COUNTS);
  const [loading, setLoading] = useState(false);
  const openRef = useRef(false);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const load = useCallback(() => {
    setLoading(true);
    return apiJson(`${API}?limit=100`)
      .then(data => {
        setItems(data.items || []);
        setCounts(data.counts || EMPTY_COUNTS);
      })
      .catch(() => {}) // locked or offline: the owner gate and connection badge already say so
      .finally(() => setLoading(false));
  }, []);

  // (Re)load whenever the socket (re)connects, which also follows an owner unlock.
  useEffect(() => {
    if (connectionStatus === 'connected') load();
  }, [connectionStatus, load]);

  useEffect(() => {
    const handle = payload => {
      if (payload?.counts) setCounts(payload.counts);
      if (payload?.item) setItems(prev => mergeNotification(prev, payload.item));
      else if (openRef.current) load(); // read, dismissed or cleared elsewhere
      if (shouldToast(payload)) toastFor(payload.item);
    };
    on('notifications:changed', handle);
    return () => off('notifications:changed', handle);
  }, [on, off, load]);

  const openPanel = () => {
    setOpen(true);
    load();
  };

  // Applies a server answer: the changed item (if any) and the fresh counts.
  const apply = data => {
    if (data?.item) setItems(prev => mergeNotification(prev, data.item));
    if (data?.counts) setCounts(data.counts);
  };
  const fail = err => toast.error(err.message || 'Notification update failed');

  const markRead = id => apiJson(`${API}/${id}/read`, { method: 'POST' }).then(apply, fail);
  const dismiss = id => apiJson(`${API}/${id}/dismiss`, { method: 'POST' }).then(apply, fail);

  const openLink = item => {
    if (!isInAppLink(item.link)) return;
    setOpen(false);
    navigate(item.link);
    if (!item.read) markRead(item.id);
  };

  const readAll = () =>
    apiJson(`${API}/read-all`, { method: 'POST' }).then(data => {
      setItems(prev => prev.map(item => ({ ...item, read: true })));
      apply(data);
    }, fail);

  const clearRead = async () => {
    const ok = await confirm({
      title: 'Clear read notifications?',
      body: 'Every read notification is removed. Unread ones stay.',
      confirmLabel: 'Clear',
      danger: true,
    });
    if (!ok) return;
    await apiJson(API, { method: 'DELETE' }).then(data => {
      setItems(prev => prev.filter(item => !item.read));
      apply(data);
      toast.success(`Cleared ${data.removed} notification${data.removed === 1 ? '' : 's'}`);
    }, fail);
  };

  const highest = highestPriority(counts);
  const label = badgeLabel(counts.unread);

  return (
    <>
      <button
        type="button"
        onClick={openPanel}
        className="relative flex min-h-[40px] min-w-[40px] items-center justify-center rounded p-2 text-text-secondary hover:bg-surface-raised hover:text-text-primary"
        aria-label={bellLabel(counts)}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="notification-bell"
        data-priority={highest || 'none'}
      >
        <Bell
          size={20}
          aria-hidden="true"
          className={highest ? PRIORITY_TONES[highest].text : ''}
        />
        {label && (
          <span
            className={`absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full px-1 text-center text-[10px] font-bold leading-[18px] ${PRIORITY_TONES[highest].badge}`}
            aria-hidden="true"
            data-testid="notification-badge"
          >
            {label}
          </span>
        )}
      </button>
      <NotificationPanel
        open={open}
        onClose={() => setOpen(false)}
        items={items}
        counts={counts}
        loading={loading}
        onOpen={openLink}
        onRead={markRead}
        onDismiss={dismiss}
        onReadAll={readAll}
        onClearRead={clearRead}
      />
    </>
  );
}

export default NotificationBell;
