import toast from 'react-hot-toast';
import { apiFetch } from '@void/utils/api';
import { API } from './view.js';

// JSON request under /api/animation. Resolves the body, or null after showing the error as a toast;
// with { quiet: true } the error is returned as { error: { message, reasons, line } } instead.
export const request = async (path, { method = 'GET', body, quiet = false } = {}) => {
  const res = await apiFetch(`${API}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(error => ({ ok: false, status: 0, json: async () => ({ error: error.message }) }));
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const error = { message: data.error || `Request failed (${res.status})`, reasons: data.reasons, line: data.line, origin: data.origin };
  if (quiet) return { error };
  toast.error(error.message);
  return null;
};
