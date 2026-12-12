import { installFetchAuth } from './fetch-auth.js';

// Plain fetch for calls that need the Response itself (streams, uploads, binary downloads).
// Auth lives in one place, the fetch interceptor (fetch-auth.js): it adds the owner key to every API
// request and asks for an unlock on a 401 (sign-in routes excepted). main.jsx installs it at startup;
// installing again here is a no-op that keeps this helper correct wherever it is loaded.
export const apiFetch = (path, opts) => installFetchAuth()(path, opts);

// JSON helper: object bodies are stringified; non-2xx throws an Error with the server's error message,
// the reply's `status` and its parsed body as `data` (null when it was not JSON).
// requireSuccess: also throw on a `{ success: false }` body, for routes that report failure with a 200
// (the message is the body's `error`, else its `message`).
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
