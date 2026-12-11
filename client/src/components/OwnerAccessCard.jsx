import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Smartphone, LogOut, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../utils/api';
import { fetchOwnerStatus, signOut } from '../utils/owner';

const MIN_LENGTH = 8;

const formatDate = ms => new Date(ms).toLocaleString();

// Settings → General: set/change/remove the owner password and manage signed-in devices.
const OwnerAccessCard = () => {
  const [status, setStatus] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const s = await fetchOwnerStatus();
    setStatus(s);
    if (s?.owner) {
      const data = await apiJson('/api/owner/sessions').catch(() => ({ sessions: [] }));
      setSessions(data.sessions);
    }
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener('void:owner-changed', refresh);
    return () => window.removeEventListener('void:owner-changed', refresh);
  }, [refresh]);

  const run = async (action, success) => {
    setBusy(true);
    const result = await action().then(
      data => ({ data }),
      error => ({ error })
    );
    setBusy(false);
    if (result.error) {
      toast.error(result.error.message);
      return false;
    }
    if (success) toast.success(typeof success === 'function' ? success(result.data) : success);
    await refresh();
    return true;
  };

  const savePassword = async e => {
    e.preventDefault();
    if (next.length < MIN_LENGTH) return toast.error(`Use at least ${MIN_LENGTH} characters`);
    if (next !== confirm) return toast.error('The new passwords do not match');
    const ok = await run(
      () =>
        apiJson('/api/owner/password', {
          method: 'PUT',
          body: { newPassword: next, currentPassword: current || undefined },
        }),
      data =>
        data.revoked
          ? `Password saved; signed out ${data.revoked} other device(s)`
          : 'Password saved'
    );
    if (ok) {
      setCurrent('');
      setNext('');
      setConfirm('');
    }
  };

  const removePassword = () =>
    run(
      () =>
        apiJson('/api/owner/password', { method: 'DELETE', body: { currentPassword: current } }),
      'Password removed; every device was signed out'
    ).then(ok => ok && setCurrent(''));

  const revoke = id =>
    run(() => apiJson(`/api/owner/sessions/${id}`, { method: 'DELETE' }), 'Device signed out');

  const revokeOthers = () =>
    run(
      () => apiJson('/api/owner/sessions', { method: 'DELETE' }),
      data => `Signed out ${data.revoked} device(s)`
    );

  const signOutHere = async () => {
    await signOut();
    toast.success('Signed out');
  };

  const card = children => (
    <div className="card" data-testid="owner-access">
      <h3 className="text-lg font-medium text-[var(--color-text-primary)] mb-2 flex items-center gap-2">
        <KeyRound className="w-5 h-5" />
        Owner access
      </h3>
      {children}
    </div>
  );

  if (!status) return card(<p className="text-sm text-[var(--color-text-secondary)]">Loading…</p>);

  if (!status.owner) {
    return card(
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-[var(--color-text-secondary)]">
          Sign in as the owner to manage the password and devices.
        </p>
        <button
          className="btn btn-primary"
          onClick={() => window.dispatchEvent(new Event('void:owner-required'))}
        >
          Sign in
        </button>
      </div>
    );
  }

  const currentSession = sessions.find(s => s.current);

  return card(
    <div className="space-y-6">
      <p className="text-sm text-[var(--color-text-secondary)]">
        {status.passwordSet
          ? 'Phones and other devices on your network can sign in as the owner with this password. Each sign-in is a device session you can revoke below.'
          : 'Set a password so phones and other devices on your network can sign in as the owner without copying the owner key.'}
      </p>

      <form onSubmit={savePassword} className="grid gap-3 sm:grid-cols-3">
        {status.passwordSet && (
          <input
            type="password"
            autoComplete="current-password"
            className="form-input"
            placeholder="Current password"
            value={current}
            onChange={e => setCurrent(e.target.value)}
          />
        )}
        <input
          type="password"
          autoComplete="new-password"
          className="form-input"
          placeholder={status.passwordSet ? 'New password' : `Password (${MIN_LENGTH}+ characters)`}
          value={next}
          onChange={e => setNext(e.target.value)}
        />
        <input
          type="password"
          autoComplete="new-password"
          className="form-input"
          placeholder="Confirm password"
          value={confirm}
          onChange={e => setConfirm(e.target.value)}
        />
        <div className="sm:col-span-3 flex flex-wrap gap-2">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || !next || !confirm || (status.passwordSet && !current)}
          >
            {status.passwordSet ? 'Change password' : 'Set password'}
          </button>
          {status.passwordSet && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || !current}
              onClick={removePassword}
            >
              Remove password
            </button>
          )}
        </div>
      </form>

      <div>
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-sm font-medium text-[var(--color-text-primary)] flex items-center gap-2">
            <Smartphone className="w-4 h-4" />
            Signed-in devices
          </h4>
          <div className="flex gap-2">
            {currentSession && (
              <button className="btn btn-secondary text-xs" onClick={signOutHere} disabled={busy}>
                <LogOut className="w-3.5 h-3.5 inline mr-1" />
                Sign out this device
              </button>
            )}
            {sessions.some(s => !s.current) && (
              <button className="btn btn-secondary text-xs" onClick={revokeOthers} disabled={busy}>
                Sign out other devices
              </button>
            )}
          </div>
        </div>
        {sessions.length === 0 ? (
          <p className="text-sm text-[var(--color-text-tertiary)]">
            No devices are signed in with the password.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {sessions.map(s => (
              <li key={s.id} className="flex items-center justify-between py-2 text-sm">
                <div>
                  <span className="text-[var(--color-text-primary)]">{s.label}</span>
                  {s.current && (
                    <span className="ml-2 text-xs text-[var(--color-primary)]">this device</span>
                  )}
                  <div className="text-xs text-[var(--color-text-tertiary)]">
                    Signed in {formatDate(s.createdAt)} · expires {formatDate(s.expiresAt)}
                  </div>
                </div>
                {!s.current && (
                  <button
                    className="p-2 text-[var(--color-text-secondary)] hover:text-[var(--color-error)]"
                    title="Sign out this device"
                    aria-label={`Sign out ${s.label}`}
                    onClick={() => revoke(s.id)}
                    disabled={busy}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

export default OwnerAccessCard;
