import { apiFetch, apiJson } from './api.js';

// A plugin's API prefix, as the server mounts it (ctx.apiPath): '/mud' -> '/api/mud'
export const pluginApiPath = mountPath => `/api${mountPath}`;

const aborted = (error, signal) => Boolean(signal?.aborted) || error?.name === 'AbortError';

/**
 * Requests under one plugin's API path. Plugin pages get one bound to their current mount path from
 * usePluginApi() (@void/contexts/PluginContext); plain modules take it as an argument.
 *
 * - url(path): apiPath + path
 * - fetch(path, opts): apiFetch under apiPath (the raw Response: files, blobs, status checks)
 * - json(path, opts): apiJson under apiPath; rejects with the server's message (error.status, error.data)
 * - request(path, opts): json that never rejects. A failure goes to notify (the core passes a toast)
 *   and resolves null; opts.failure prefixes the message ("Save failed: <message>"), opts.quiet skips
 *   notify, and an aborted request (opts.signal) resolves null without notifying.
 */
export const createPluginApi = (apiPath, { notify }) => {
  const url = path => `${apiPath}${path}`;
  const json = (path, opts) => apiJson(url(path), opts);
  const request = (path, { failure, quiet = false, ...opts } = {}) =>
    json(path, opts).catch(error => {
      if (!quiet && !aborted(error, opts.signal)) {
        notify(failure ? `${failure}: ${error.message}` : error.message);
      }
      return null;
    });
  return { apiPath, url, fetch: (path, opts) => apiFetch(url(path), opts), json, request };
};
