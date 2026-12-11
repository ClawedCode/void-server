// Client copy of the optional-feature states (GET /api/features), shared by the sidebar, the command
// palette, the page guard and Settings › Features. Until the list loads (or when it cannot be read)
// every feature counts as on: the server still blocks a turned-off feature's API either way.
import { apiJson } from '../utils/api.js';

export const isFeatureOn = (snapshot, id) =>
  !id || snapshot?.features?.find(feature => feature.id === id)?.enabled !== false;

export const createFeatureStore = ({ fetchJson = apiJson } = {}) => {
  let snapshot = { loaded: false, error: null, features: [] };
  const listeners = new Set();
  const publish = next => {
    snapshot = next;
    listeners.forEach(fn => fn());
  };

  const load = () =>
    fetchJson('/api/features').then(
      data => publish({ loaded: true, error: null, features: data?.features || [] }),
      err => publish({ ...snapshot, error: err.message })
    );

  // enabled: true / false stores an override, null clears it. Resolves the updated feature.
  const set = async (id, enabled) => {
    const { feature } = await fetchJson(`/api/features/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: { enabled },
    });
    publish({ ...snapshot, features: snapshot.features.map(f => (f.id === id ? feature : f)) });
    return feature;
  };

  const subscribe = fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  return { getSnapshot: () => snapshot, subscribe, load, set };
};

export const featureStore = createFeatureStore();
