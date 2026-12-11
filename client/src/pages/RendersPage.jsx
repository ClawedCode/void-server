import React, { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Film, RefreshCw } from 'lucide-react';
import { EmptyState, PageHeader, Spinner, confirm } from '../components/ui';
import RenderForm from '../components/renders/RenderForm';
import RenderList from '../components/renders/RenderList';
import RenderPreview from '../components/renders/RenderPreview';
import { useWebSocket } from '../contexts/WebSocketContext';
import { apiJson } from '../utils/api';
import { startInterval } from '../utils/interval';
import { ACTIVE_STATUSES, mergeRenderEvent } from '../lib/renders';

const POLL_MS = 3000;

// Renders: generative code (GLSL, canvas, three.js) to MP4, WebM, GIF or PNG, with progress over
// the socket and the quality checks of each finished video. See docs/MEDIA.md.
const RendersPage = () => {
  const { on, off } = useWebSocket();
  const [renders, setRenders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);

  const load = useCallback(async ({ quiet = false } = {}) => {
    const result = await apiJson('/api/media/renders').then(
      body => ({ body }),
      error => ({ error })
    );
    setLoading(false);
    if (result.error) {
      if (!quiet) toast.error(`Renders: ${result.error.message}`);
      return;
    }
    setRenders(result.body.renders);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Live progress from the server; polling covers a dropped socket while something is running
  useEffect(() => {
    const onProgress = payload => setRenders(list => mergeRenderEvent(list, payload));
    on('media-render:progress', onProgress);
    return () => off('media-render:progress', onProgress);
  }, [on, off]);

  const anyActive = renders.some(r => ACTIVE_STATUSES.includes(r.status));
  useEffect(() => {
    if (!anyActive) return undefined;
    return startInterval(() => load({ quiet: true }), POLL_MS);
  }, [anyActive, load]);

  const queued = id => {
    setSelectedId(id);
    load({ quiet: true });
  };

  const remove = async render => {
    const active = ACTIVE_STATUSES.includes(render.status);
    const ok = await confirm({
      title: active ? 'Cancel this render?' : 'Delete this render?',
      body: active
        ? 'The frames rendered so far are discarded.'
        : 'The file and its metadata are removed.',
      confirmLabel: active ? 'Cancel render' : 'Delete',
      danger: true,
    });
    if (!ok) return;
    const result = await apiJson(`/api/media/renders/${render.id}`, { method: 'DELETE' }).then(
      () => ({}),
      error => ({ error })
    );
    if (result.error) {
      toast.error(`Could not delete the render: ${result.error.message}`);
      return;
    }
    setRenders(list => mergeRenderEvent(list, { id: render.id, deleted: true }));
    if (selectedId === render.id) setSelectedId(null);
  };

  const selected = renders.find(r => r.id === selectedId) || null;

  return (
    <div className="space-y-6" data-testid="renders-page">
      <PageHeader
        icon={Film}
        title="Renders"
        description="Turn shader, canvas or three.js code into MP4, WebM, GIF or PNG, rendered offline and frame-exact."
        actions={
          <button
            type="button"
            className="btn btn-secondary flex items-center gap-2"
            onClick={() => load()}
            data-testid="renders-refresh"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Refresh
          </button>
        }
      />
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        <RenderForm onQueued={queued} />
        <div className="space-y-6">
          {selected && <RenderPreview render={selected} />}
          <section className="card space-y-3" aria-label="Renders">
            <h2 className="text-lg font-semibold text-text-primary">Renders</h2>
            {loading && <Spinner label="Loading renders" />}
            {!loading && renders.length === 0 && (
              <EmptyState
                icon={Film}
                title="No renders yet"
                hint="Pick a kind, edit the example and press Render."
                compact
              />
            )}
            {renders.length > 0 && (
              <RenderList
                renders={renders}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onDelete={remove}
              />
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

export default RendersPage;
