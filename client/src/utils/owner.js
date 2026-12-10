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
