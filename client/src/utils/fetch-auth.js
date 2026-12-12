import { ensureOwnerKey, getOwnerKey } from './owner.js';

// Every API route needs the owner, so every same-origin /api/* and /wallet/api/* request carries the stored
// credential (owner key or password session), including plain fetch() calls in pages and plugins.
// (/wallet/api/* is the wallet API; /wallet alone is a page.)
// A 401 asks for owner sign-in, except from the sign-in endpoints themselves.
// A browser without a credential first waits for the loopback auto-unlock (asked once per page load), so the
// first calls of a fresh install carry the key instead of answering 401 and raising the sign-in dialog on
// the server machine. Other devices get a refusal from that one request and go on to the dialog as before.
const MARK = Symbol.for('void.fetchAuth');
const SIGN_IN = /^\/api\/owner\/(key|verify|login|logout|status)\/?$/;

const apiPathOf = input => {
  const raw = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
  if (!raw) return null;
  const url = new URL(raw, globalThis.location.href);
  if (url.origin !== globalThis.location.origin) return null;
  const path = url.pathname.toLowerCase();
  return path.startsWith('/api/') || path.startsWith('/wallet/api/') ? path : null;
};

export const installFetchAuth = () => {
  const original = globalThis.fetch;
  if (original[MARK]) return original;

  let autoUnlock = null;
  const wrapped = async (input, init = {}) => {
    const path = apiPathOf(input);
    if (!path) return original(input, init);
    if (!getOwnerKey() && !SIGN_IN.test(path)) await (autoUnlock ??= ensureOwnerKey());

    const headers = new Headers(
      init.headers ?? (input instanceof Request ? input.headers : undefined)
    );
    const key = getOwnerKey();
    if (key && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${key}`);

    const res = await original(input, { ...init, headers });
    if (res.status === 401 && !SIGN_IN.test(path))
      window.dispatchEvent(new Event('void:owner-required'));
    return res;
  };
  wrapped[MARK] = true;
  globalThis.fetch = wrapped;
  return wrapped;
};
