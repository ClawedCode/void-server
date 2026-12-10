import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { apiJson } from '@void/utils/api';

const BASE = '/api/mud/library';

// Failures surface as toasts and resolve to null so callers can branch without try/catch
const guarded = (promise, failure) => promise.catch(err => {
  toast.error(`${failure}: ${err.message}`);
  return null;
});

const send = (method, path, body) => apiJson(`${BASE}${path}`, { method, body });

// List payloads are an array or `{ [kind]: [...] }`; templates pass their own `select`
const selectList = (data, kind) => (Array.isArray(data) ? data : data[kind] || []);

// Templates are stored as an object keyed by id
export const selectTemplates = data => Object.entries(data || {}).map(([id, template]) => ({ ...template, id }));

// Library CRUD for one kind: themes | items | clues | encounters | locations | invitations | maps | templates
export default function useMudLibrary(kind, select = selectList) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const data = await guarded(apiJson(`${BASE}/${kind}`), `Failed to load ${kind}`);
    if (data) setItems(select(data, kind));
    setLoading(false);
  }, [kind, select]);

  useEffect(() => {
    reload();
  }, [reload]);

  const mutate = async (request, failure, success) => {
    const result = await guarded(request, failure);
    if (result) {
      toast.success(success);
      await reload();
    }
    return result;
  };

  const create = entry => mutate(send('POST', `/${kind}`, entry), 'Create failed', 'Created');
  const update = (id, entry) => mutate(send('PUT', `/${kind}/${id}`, entry), 'Update failed', 'Saved');
  const remove = id => mutate(send('DELETE', `/${kind}/${id}`), 'Delete failed', 'Deleted');

  // AI generation; the server answers 503 with a readable message when no provider is available
  const generate = async ({ count, themeId, prompt } = {}) => {
    const body = { count: Number(count) || undefined, prompt: prompt || undefined };
    if (themeId && themeId !== 'any') body.themeId = themeId;
    const result = await guarded(send('POST', `/${kind}/generate`, body), 'Generation failed');
    if (result) {
      const made = Array.isArray(result) ? result : result[kind] || [];
      toast.success(`Generated ${made.length} ${kind}`);
      await reload();
    }
    return result;
  };

  return { items, loading, create, update, remove, generate, reload };
}

// Themes only: ask the model to improve affinity fields across all content kinds
export const enrichThemeAffinity = themeId =>
  guarded(send('POST', `/themes/${themeId}/enrich-affinity`), 'Affinity enrichment failed');
