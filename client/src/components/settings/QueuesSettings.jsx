import React, { useEffect, useState } from 'react';
import { AlertTriangle, ListOrdered } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { formatDuration } from '../../utils/format';
import { SlotQueueList, confirm } from '../ui';

const REFRESH_MS = 15000;

const queueKey = queue => `${queue.owner}/${queue.name}`;
const queueUrl = key => `/api/queues/${key.split('/').map(encodeURIComponent).join('/')}`;
const ownerLabel = owner => owner.replace(/^void-plugin-/, '');

const countsText = ({ queued, running, failed }) =>
  [`${queued} queued`, running && `${running} running`, failed && `${failed} failed`]
    .filter(Boolean)
    .join(', ');

// Settings → Jobs: the time-slotted queues plugins keep (the `queue` capability). Pick a queue to
// see its items in slot order, reorder the untimed ones, retry failed items or remove items.
const QueuesSettings = () => {
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);

  const list = useVisibleRefetch(signal => apiJson('/api/queues', { signal }), {
    intervalMs: REFRESH_MS,
  });
  const queues = list.data?.queues ?? null;

  // Select the first queue once the list arrives, and drop a selection whose queue went away
  useEffect(() => {
    if (!queues) return;
    if (!queues.some(queue => queueKey(queue) === selected)) {
      setSelected(queues.length ? queueKey(queues[0]) : null);
    }
  }, [queues, selected]);

  const detail = useVisibleRefetch(
    signal => apiJson(queueUrl(selected), { signal }).then(body => body.queue),
    { intervalMs: REFRESH_MS, enabled: Boolean(selected), deps: [selected] }
  );
  const queue = detail.data && queueKey(detail.data) === selected ? detail.data : null;

  const change = async (path, options, success) => {
    setBusy(true);
    const result = await apiJson(`${queueUrl(selected)}${path}`, options).then(
      () => ({ ok: true }),
      error => ({ error })
    );
    setBusy(false);
    if (result.error) toast.error(result.error.message);
    else if (success) toast.success(success);
    await Promise.all([detail.refetch(), list.refetch()]);
  };

  const reorder = ids => change('/reorder', { method: 'POST', body: { ids } });
  const retry = item =>
    change(
      `/items/${encodeURIComponent(item.id)}/retry`,
      { method: 'POST' },
      `${item.id} queued again`
    );
  const remove = async item => {
    const ok = await confirm({
      title: `Remove ${item.id}?`,
      body: 'The item leaves the queue; the plugin will not run it.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok)
      await change(
        `/items/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' },
        `${item.id} removed`
      );
  };

  const loadError = list.error?.message ?? detail.error?.message ?? null;

  return (
    <div className="card mt-6" data-testid="queues-settings">
      <h3 className="text-lg font-medium text-text-primary mb-1 flex items-center gap-2">
        <ListOrdered className="w-5 h-5" />
        Queues
      </h3>
      <p className="text-sm text-text-secondary mb-4">
        Work plugins line up to run one slot at a time (renders, imports). Items with a fixed time
        keep it; the others take the next free slot, and you can change their order.
      </p>

      {loadError && (
        <p className="text-sm text-error flex items-center gap-2 mb-3">
          <AlertTriangle className="w-4 h-4" />
          Could not load queues: {loadError}
        </p>
      )}

      {queues === null && !loadError && <p className="text-sm text-text-secondary">Loading…</p>}

      {queues?.length === 0 && (
        <p className="text-sm text-text-secondary" data-testid="queues-empty">
          No queues yet. Plugins with the queue capability create them when they line up work.
        </p>
      )}

      {queues?.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Queues">
            {queues.map(q => {
              const key = queueKey(q);
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`queue-pick-${q.owner}-${q.name}`}
                  aria-pressed={key === selected}
                  onClick={() => setSelected(key)}
                  className={`px-3 py-2 rounded-lg border text-left text-sm transition-colors ${
                    key === selected
                      ? 'border-primary text-primary bg-primary/10'
                      : 'border-border text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <span className="font-medium">
                    {ownerLabel(q.owner)} / {q.name}
                  </span>
                  <span className="block text-xs text-text-tertiary">
                    {formatDuration(q.slotMs)} slots · {countsText(q.counts)}
                  </span>
                </button>
              );
            })}
          </div>

          {queue ? (
            <SlotQueueList
              items={queue.items}
              busy={busy}
              onReorder={reorder}
              onRetry={retry}
              onRemove={remove}
              testId="queue-items"
            />
          ) : (
            !loadError && <p className="text-sm text-text-secondary">Loading…</p>
          )}
        </div>
      )}
    </div>
  );
};

export default QueuesSettings;
