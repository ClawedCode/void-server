import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import {
  ensureOwnerKey,
  verifyOwnerKey,
  fetchOwnerStatus,
  loginWithPassword,
} from '../utils/owner';

const MESSAGES = {
  invalid: { password: 'Incorrect password', key: 'Invalid owner key' },
  'rate-limited': 'Too many attempts. Try again in a minute.',
  'no-password': 'No owner password is set on the server. Use the owner key instead.',
  unreachable: 'Could not reach the server',
};

// Auto-unlocks loopback browsers on mount; shows an unlock modal when an owner-only call returns 401.
// Other devices sign in with the owner password when one is set, or paste the owner key.
const OwnerGate = () => {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('key');
  const [passwordSet, setPasswordSet] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ensureOwnerKey();
    const show = () => setOpen(true);
    window.addEventListener('void:owner-required', show);
    return () => window.removeEventListener('void:owner-required', show);
  }, []);

  // Prefer the password form whenever the server has one.
  useEffect(() => {
    if (!open) return;
    fetchOwnerStatus().then(status => {
      const hasPassword = Boolean(status?.passwordSet);
      setPasswordSet(hasPassword);
      setMode(hasPassword ? 'password' : 'key');
    });
  }, [open]);

  const switchMode = next => {
    setMode(next);
    setValue('');
  };

  const submit = async e => {
    e.preventDefault();
    const input = mode === 'key' ? value.trim() : value;
    if (!input) return;
    setBusy(true);
    const { result, status } =
      mode === 'password' ? await loginWithPassword(input) : await verifyOwnerKey(input);
    setBusy(false);

    if (result === 'unlocked') {
      setValue('');
      setOpen(false);
      toast.success(mode === 'password' ? 'Signed in' : 'Unlocked');
      return;
    }
    const message = MESSAGES[result];
    toast.error(
      (typeof message === 'object' ? message[mode] : message) ||
        `Could not verify (HTTP ${status}). Try again.`
    );
  };

  if (!open) return null;

  const isPassword = mode === 'password';

  return (
    <div className="fixed inset-0 bg-black/80 z-[200] flex items-center justify-center p-4">
      <form
        onSubmit={submit}
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg w-full max-w-md p-6"
      >
        <h2 className="text-lg font-semibold text-[var(--color-text-primary)] mb-2">
          {isPassword ? 'Owner sign-in' : 'Owner key required'}
        </h2>
        <p className="text-sm text-[var(--color-text-secondary)] mb-4">
          {isPassword ? (
            'Enter the owner password to sign this device in.'
          ) : (
            <>
              Paste the contents of <code>data/.owner-key</code> from the server to unlock this
              action.
              {!passwordSet &&
                ' To sign in from phones and other devices, set an owner password in Settings on the server machine.'}
            </>
          )}
        </p>
        <input
          type="password"
          autoFocus
          autoComplete={isPassword ? 'current-password' : 'off'}
          className="form-input w-full mb-4"
          placeholder={isPassword ? 'Owner password' : 'Owner key'}
          value={value}
          onChange={e => setValue(e.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          {passwordSet ? (
            <button
              type="button"
              className="text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-primary)] underline"
              onClick={() => switchMode(isPassword ? 'key' : 'password')}
            >
              {isPassword ? 'Use the owner key instead' : 'Use the password instead'}
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || !value.trim()}>
              {busy ? 'Checking...' : isPassword ? 'Sign in' : 'Unlock'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

export default OwnerGate;
