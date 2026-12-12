import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { usePluginApi } from '@void/contexts/PluginContext';

// Library requests: failures show as toasts ("<failure>: <message>") and resolve to null, so callers
// branch without try/catch
const send = (api, method, path, body, failure) => api.request(`/library${path}`, { method, body, failure });

// List payloads are an array or `{ [kind]: [...] }`; templates pass their own `select`
const selectList = (data, kind) => (Array.isArray(data) ? data : data[kind] || []);

// Templates are stored as an object keyed by id
export const selectTemplates = data => Object.entries(data || {}).map(([id, template]) => ({ ...template, id }));

// Library CRUD for one kind: themes | items | clues | encounters | locations | invitations | maps | templates
export default function useMudLibrary(kind, select = selectList) {
  const api = usePluginApi();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const data = await send(api, 'GET', `/${kind}`, undefined, `Failed to load ${kind}`);
    if (data) setItems(select(data, kind));
    setLoading(false);
  }, [api, kind, select]);

  useEffect(() => {
    reload();
  }, [reload]);

  const mutate = async (request, success) => {
    const result = await request;
    if (result) {
      toast.success(success);
      await reload();
    }
    return result;
  };

  const create = entry => mutate(send(api, 'POST', `/${kind}`, entry, 'Create failed'), 'Created');
  const update = (id, entry) => mutate(send(api, 'PUT', `/${kind}/${id}`, entry, 'Update failed'), 'Saved');
  const remove = id => mutate(send(api, 'DELETE', `/${kind}/${id}`, undefined, 'Delete failed'), 'Deleted');

  // AI generation; the server answers 503 with a readable message when no provider is available
  const generate = async ({ count, themeId, prompt } = {}) => {
    const body = { count: Number(count) || undefined, prompt: prompt || undefined };
    if (themeId && themeId !== 'any') body.themeId = themeId;
    const result = await send(api, 'POST', `/${kind}/generate`, body, 'Generation failed');
    if (result) {
      const made = Array.isArray(result) ? result : result[kind] || [];
      toast.success(`Generated ${made.length} ${kind}`);
      await reload();
    }
    return result;
  };

  return { items, loading, create, update, remove, generate, reload };
}

// Themes only: ask the model to improve affinity fields across all content kinds (api: usePluginApi())
export const enrichThemeAffinity = (api, themeId) =>
  send(api, 'POST', `/themes/${themeId}/enrich-affinity`, undefined, 'Affinity enrichment failed');
