import { getOwnerKey } from './owner.js';

// fetch wrapper that attaches the owner key and asks for an unlock on 401.
export const apiFetch = async (path, opts = {}) => {
  const headers = new Headers(opts.headers);
  const key = getOwnerKey();
  if (key) headers.set('Authorization', `Bearer ${key}`);

  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) window.dispatchEvent(new Event('void:owner-required'));
  return res;
};

// JSON helper: object bodies are stringified; non-2xx throws the server's error message.
// requireSuccess: also throw on a `{ success: false }` body, for routes that report failure with a 200
// (the message is the body's `error`, else its `message`).
// The thrown Error carries the HTTP `status` and the parsed body as `data` (e.g. an error `code`).
export const apiJson = async (path, { requireSuccess = false, ...opts } = {}) => {
  const headers = new Headers(opts.headers);
  let body = opts.body;
  if (
    body !== undefined &&
    body !== null &&
    typeof body === 'object' &&
    !(body instanceof FormData) &&
    !(body instanceof Blob) &&
    !(body instanceof URLSearchParams) &&
    !(body instanceof ArrayBuffer)
  ) {
    body = JSON.stringify(body);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  }

  const res = await apiFetch(path, { ...opts, headers, body });
  const data = await res.json().catch(() => null);
  if (!res.ok || (requireSuccess && data?.success === false)) {
    const message =
      data?.error ||
      (res.ok ? data?.message || 'Request failed' : res.statusText) ||
      `Request failed (${res.status})`;
    throw Object.assign(new Error(message), { status: res.status, data });
  }
  return data;
};
