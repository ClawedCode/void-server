import { useState } from 'react';
import toast from 'react-hot-toast';
import { Lock, LockOpen, RefreshCw, Loader } from 'lucide-react';
import { CopyButton, confirm } from '../ui';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { apiJson } from '../../utils/api';
import { toneView, tailscaleView } from './exposureView';

// Settings › General: Tailscale HTTPS (tailscale serve proxying https://<machine>.<tailnet>.ts.net to this
// server). Only devices on the owner's tailnet can open it; Funnel (public internet) is not offered.

const confirmEnable = status =>
  confirm({
    title: 'Turn on Tailscale HTTPS?',
    body: (
      <>
        <p>
          Tailscale will serve this server at <strong>https://{status.hostname}</strong>, with a
          certificate for your tailnet, to devices signed in to your tailnet only.
        </p>
        <p className="mt-2">
          It runs <code>tailscale serve</code> in the background and keeps running after void-server
          stops, until you turn it off here or with the Tailscale CLI. Plain HTTP on port{' '}
          {status.port} stays open as before.
        </p>
      </>
    ),
    confirmLabel: 'Turn on HTTPS',
  });

const TailscaleCard = () => {
  const [busy, setBusy] = useState(false);
  const {
    data: status,
    error,
    loading,
    refetch,
  } = useVisibleRefetch(signal =>
    apiJson('/api/system/tailscale', { signal }).then(res => res.status)
  );
  const view = tailscaleView(status);
  const tone = toneView(view.tone);

  const change = async enable => {
    if (enable && !(await confirmEnable(status))) return;
    setBusy(true);
    const result = await apiJson('/api/system/tailscale/serve', {
      method: enable ? 'POST' : 'DELETE',
    }).then(
      res => res.status,
      err => {
        toast.error(err.message);
        return null;
      }
    );
    setBusy(false);
    if (result) toast.success(enable ? `HTTPS is on: ${result.url}` : 'Tailscale HTTPS is off');
    refetch();
  };

  return (
    <div className="card space-y-3" id="tailscale-https" data-testid="tailscale-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-medium text-text-primary flex items-center gap-2">
          {status?.state === 'on' ? (
            <Lock className="w-5 h-5" aria-hidden="true" />
          ) : (
            <LockOpen className="w-5 h-5" aria-hidden="true" />
          )}
          Tailscale HTTPS
        </h3>
        <div className="flex items-center gap-2">
          {status && (
            <span
              className={`px-2 py-0.5 rounded-md text-xs font-medium ${tone.bg} ${tone.text}`}
              data-testid="tailscale-state"
              data-state={status.state}
            >
              {view.label}
            </span>
          )}
          <button
            type="button"
            className="btn btn-secondary text-xs inline-flex items-center gap-1.5"
            onClick={refetch}
            disabled={loading || busy}
            data-testid="tailscale-refresh"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <p className="text-sm text-text-secondary">
        Serve this server over HTTPS to your own devices through Tailscale, so a password sign-in
        from a phone or laptop is encrypted end to end. Nothing is installed or exposed to the
        public internet.
      </p>

      {!status && !error && (
        <p className="text-sm text-text-secondary flex items-center gap-2">
          <Loader className="w-4 h-4 animate-spin text-warning" />
          Checking Tailscale...
        </p>
      )}
      {error && (
        <p className="text-sm text-error" data-testid="tailscale-error">
          Could not check Tailscale: {error.message}
        </p>
      )}

      {status && (
        <div className="p-3 rounded-lg bg-surface-raised space-y-2" data-testid="tailscale-status">
          <p className="text-sm text-text-primary break-words" data-testid="tailscale-message">
            {status.message}
          </p>
          {status.nextStep && (
            <p
              className="text-xs text-text-secondary break-words"
              data-testid="tailscale-next-step"
            >
              <span className="text-accent">→</span> {status.nextStep}
            </p>
          )}
          {status.detail && (
            <p className="text-xs text-text-tertiary font-mono break-words">{status.detail}</p>
          )}
          {status.url && (
            <div className="flex items-center gap-2">
              <a
                href={status.url}
                className="text-sm font-mono text-accent hover:underline break-all"
                target="_blank"
                rel="noreferrer"
                data-testid="tailscale-url"
              >
                {status.url}
              </a>
              <CopyButton text={status.url} label="Copy the HTTPS address" />
            </div>
          )}
          {status.version && (
            <p className="text-xs text-text-tertiary">Tailscale {status.version}</p>
          )}
        </div>
      )}

      {(view.canEnable || view.canDisable) && (
        <div className="flex gap-2">
          {view.canEnable && (
            <button
              type="button"
              className="btn btn-primary text-sm"
              onClick={() => change(true)}
              disabled={busy}
              data-testid="tailscale-enable"
            >
              {busy ? 'Turning on...' : 'Turn on HTTPS'}
            </button>
          )}
          {view.canDisable && (
            <button
              type="button"
              className="btn btn-secondary text-sm"
              onClick={() => change(false)}
              disabled={busy}
              data-testid="tailscale-disable"
            >
              {busy ? 'Turning off...' : 'Turn off HTTPS'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default TailscaleCard;
