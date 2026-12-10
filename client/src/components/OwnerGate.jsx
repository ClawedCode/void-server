import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { ensureOwnerKey, setOwnerKey, clearOwnerKey } from '../utils/owner';

// Auto-unlocks loopback browsers on mount; shows an unlock modal when an owner-only call returns 401.
const OwnerGate = () => {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ensureOwnerKey();
    const show = () => setOpen(true);
    window.addEventListener('void:owner-required', show);
    return () => window.removeEventListener('void:owner-required', show);
  }, []);

  const submit = async e => {
    e.preventDefault();
    const key = value.trim();
    if (!key) return;
    setBusy(true);
    const res = await fetch('/api/owner/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    }).catch(() => null);
    const data = res?.ok ? await res.json().catch(() => null) : null;
    setBusy(false);

    if (data?.valid) {
      setOwnerKey(key);
      setValue('');
      setOpen(false);
      toast.success('Unlocked');
    } else if (res?.status === 429) {
      toast.error('Too many attempts. Try again in a minute.');
    } else if (res) {
      clearOwnerKey();
      toast.error('Invalid owner key');
    } else {
      toast.error('Could not reach the server');
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/80 z-[200] flex items-center justify-center p-4">
      <form
        onSubmit={submit}
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg w-full max-w-md p-6"
      >
        <h2 className="text-lg font-semibold text-[var(--color-text-primary)] mb-2">
          Owner key required
        </h2>
        <p className="text-sm text-[var(--color-text-secondary)] mb-4">
          Paste the contents of <code>data/.owner-key</code> from the server to unlock this action.
        </p>
        <input
          type="password"
          autoFocus
          autoComplete="off"
          className="form-input w-full mb-4"
          placeholder="Owner key"
          value={value}
          onChange={e => setValue(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !value.trim()}>
            {busy ? 'Checking...' : 'Unlock'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default OwnerGate;
