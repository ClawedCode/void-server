// Owner key storage. No DOM access at import time (unit tests import this under Node).
const STORAGE_KEY = 'void-owner-key';

const emit = name => window.dispatchEvent(new Event(name));

export const getOwnerKey = () => localStorage.getItem(STORAGE_KEY) || null;

export const setOwnerKey = key => {
  localStorage.setItem(STORAGE_KEY, key);
  emit('void:owner-changed');
};

export const clearOwnerKey = () => {
  localStorage.removeItem(STORAGE_KEY);
  emit('void:owner-changed');
};

// Loopback browsers get the key automatically; remote browsers get 403 and must unlock manually.
export const ensureOwnerKey = async () => {
  if (getOwnerKey()) return true;
  const res = await fetch('/api/owner/key').catch(() => null);
  if (!res?.ok) return false;
  const data = await res.json().catch(() => null);
  if (!data?.key) return false;
  setOwnerKey(data.key);
  return true;
};

// Checks a pasted key with the server. Resolves to 'unlocked' (key stored), 'invalid' (an explicit
// rejection: stored key cleared), 'rate-limited', 'error' (stored key kept) or 'unreachable'.
export const verifyOwnerKey = async key => {
  const res = await fetch('/api/owner/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
  }).catch(() => null);
  if (!res) return { result: 'unreachable' };
  const data = res.ok ? await res.json().catch(() => null) : null;
  if (data?.valid === true) {
    setOwnerKey(key);
    return { result: 'unlocked' };
  }
  if (data?.valid === false || res.status === 401) {
    clearOwnerKey();
    return { result: 'invalid' };
  }
  return { result: res.status === 429 ? 'rate-limited' : 'error', status: res.status };
};

// Plain fetch with the stored credential (the fetch interceptor and api.js import this module, so neither is used here).
const withCredential = (opts = {}) => {
  const key = getOwnerKey();
  return {
    ...opts,
    headers: { ...(opts.headers || {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
  };
};

// { owner, passwordSet } for the stored credential, or null when the server is unreachable.
export const fetchOwnerStatus = async () => {
  const res = await fetch('/api/owner/status', withCredential()).catch(() => null);
  return res?.ok ? res.json().catch(() => null) : null;
};

// Signs this device in with the owner password. Resolves to 'unlocked' (session token stored),
// 'invalid', 'rate-limited', 'no-password' (none set on the server), 'error' or 'unreachable'.
export const loginWithPassword = async password => {
  const res = await fetch('/api/owner/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  }).catch(() => null);
  if (!res) return { result: 'unreachable' };
  const data = await res.json().catch(() => null);
  if (res.ok && data?.token) {
    setOwnerKey(data.token);
    return { result: 'unlocked' };
  }
  const byStatus = { 401: 'invalid', 409: 'no-password', 429: 'rate-limited' };
  return { result: byStatus[res.status] || 'error', status: res.status };
};

// Ends this device's password session on the server (a no-op for the owner key) and forgets it here.
export const signOut = async () => {
  await fetch('/api/owner/logout', withCredential({ method: 'POST' })).catch(() => null);
  clearOwnerKey();
};
