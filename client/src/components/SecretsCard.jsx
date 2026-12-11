import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../utils/api';
import { fetchOwnerStatus } from '../utils/owner';

const NAME_PATTERN = /^(void-plugin-[A-Za-z0-9_-]+\/)?[A-Za-z0-9_.-]{1,80}$/;

const formatDate = iso => new Date(iso).toLocaleString();

// Settings → General: encrypted named secrets. Values are write-only: the server never sends them back.
const SecretsCard = () => {
  const [owner, setOwner] = useState(null);
  const [secrets, setSecrets] = useState([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [value, setValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [busy, setBusy] = useState(false);
  const valueRef = useRef(null);

  const refresh = useCallback(async () => {
    const status = await fetchOwnerStatus();
    setOwner(Boolean(status?.owner));
    if (!status?.owner) return;
    const data = await apiJson('/api/secrets').catch(error => {
      toast.error(`Secrets: ${error.message}`);
      return { secrets: [] };
    });
    setSecrets(data.secrets);
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener('void:owner-changed', refresh);
    return () => window.removeEventListener('void:owner-changed', refresh);
  }, [refresh]);

  const run = async (action, success) => {
    setBusy(true);
    const result = await action().then(
      () => ({}),
      error => ({ error })
    );
    setBusy(false);
    if (result.error) {
      toast.error(result.error.message);
      return false;
    }
    toast.success(success);
    await refresh();
    return true;
  };

  const exists = secrets.some(s => s.name === name);

  const save = async e => {
    e.preventDefault();
    if (!NAME_PATTERN.test(name)) {
      return toast.error('Names use letters, digits, "_", "." and "-" (up to 80 characters)');
    }
    const ok = await run(
      () =>
        apiJson(`/api/secrets/${encodeURIComponent(name)}`, {
          method: 'PUT',
          body: { value, description },
        }),
      exists ? `Replaced ${name}` : `Saved ${name}`
    );
    if (ok) {
      setName('');
      setDescription('');
      setValue('');
    }
  };

  const startReplace = secret => {
    setName(secret.name);
    setDescription(secret.description);
    setValue('');
    valueRef.current?.focus();
  };

  const remove = secretName =>
    run(
      () => apiJson(`/api/secrets/${encodeURIComponent(secretName)}`, { method: 'DELETE' }),
      `Deleted ${secretName}`
    ).then(() => setConfirmDelete(null));

  if (!owner) return null;

  return (
    <div className="card space-y-4" data-testid="secrets-card">
      <div>
        <h3 className="text-lg font-medium text-text-primary mb-2 flex items-center gap-2">
          <Lock className="w-5 h-5" />
          Secrets
        </h3>
        <p className="text-sm text-text-secondary">
          Encrypted on this server (AES-256-GCM) and readable only by the server and plugins that
          declare the secrets capability. Values are write-only here: replace a secret to change it.
          Plugin secrets are named <span className="font-mono">void-plugin-name/KEY</span>.
        </p>
      </div>

      <form onSubmit={save} className="grid gap-3 sm:grid-cols-3">
        <input
          data-testid="secret-name-input"
          className="form-input font-mono"
          placeholder="NAME"
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={e => setName(e.target.value.trim())}
        />
        <input
          data-testid="secret-description-input"
          className="form-input"
          placeholder="Description (optional)"
          maxLength={200}
          value={description}
          onChange={e => setDescription(e.target.value)}
        />
        <input
          ref={valueRef}
          data-testid="secret-value-input"
          type="password"
          className="form-input font-mono"
          placeholder={exists ? 'New value' : 'Value'}
          autoComplete="new-password"
          value={value}
          onChange={e => setValue(e.target.value)}
        />
        <div className="sm:col-span-3 flex gap-2">
          <button
            type="submit"
            data-testid="secret-save-button"
            className="btn btn-primary"
            disabled={busy || !name || !value}
          >
            {exists ? 'Replace secret' : 'Add secret'}
          </button>
          {(name || description || value) && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setName('');
                setDescription('');
                setValue('');
              }}
            >
              Clear
            </button>
          )}
        </div>
      </form>

      {secrets.length === 0 ? (
        <p className="text-sm text-text-tertiary">No secrets stored yet.</p>
      ) : (
        <ul className="divide-y divide-border" data-testid="secret-list">
          {secrets.map(secret => (
            <li
              key={secret.name}
              data-testid={`secret-item-${secret.name}`}
              className="flex items-center justify-between gap-4 py-2 text-sm"
            >
              <div className="min-w-0">
                <span className="font-mono text-text-primary break-all">{secret.name}</span>
                {secret.description && (
                  <span className="ml-2 text-text-secondary">{secret.description}</span>
                )}
                <div className="text-xs text-text-tertiary">
                  Added {formatDate(secret.createdAt)} · updated {formatDate(secret.updatedAt)}
                </div>
              </div>
              {confirmDelete === secret.name ? (
                <div className="flex gap-2 shrink-0">
                  <button
                    data-testid={`secret-delete-confirm-${secret.name}`}
                    className="btn btn-danger text-xs"
                    disabled={busy}
                    onClick={() => remove(secret.name)}
                  >
                    Delete
                  </button>
                  <button
                    className="btn btn-secondary text-xs"
                    onClick={() => setConfirmDelete(null)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex shrink-0">
                  <button
                    data-testid={`secret-replace-${secret.name}`}
                    className="p-2 text-text-secondary hover:text-primary"
                    title="Replace value"
                    aria-label={`Replace ${secret.name}`}
                    onClick={() => startReplace(secret)}
                    disabled={busy}
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    data-testid={`secret-delete-${secret.name}`}
                    className="p-2 text-text-secondary hover:text-error"
                    title="Delete secret"
                    aria-label={`Delete ${secret.name}`}
                    onClick={() => setConfirmDelete(secret.name)}
                    disabled={busy}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default SecretsCard;
