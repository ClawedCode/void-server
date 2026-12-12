import { Link } from 'react-router-dom';
import { Network, AlertTriangle, Info, RefreshCw, Loader } from 'lucide-react';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { apiJson } from '../../utils/api';
import { toneView, bindLabel, kindLabel, reachLabel, tlsLabel, authLabel } from './exposureView';

// Dashboard widget (core:exposure): where the server listens, who can reach it, HTTPS, sign-in state
// and warnings, from GET /api/system/exposure. Tailscale HTTPS is switched in Settings › General.

const Pill = ({ tone, children, testId }) => {
  const view = toneView(tone);
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium ${view.bg} ${view.text}`}
      data-testid={testId}
    >
      {children}
    </span>
  );
};

const Row = ({ label, children, testId }) => (
  <div
    className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3 py-2 border-b border-border last:border-b-0"
    data-testid={testId}
  >
    <dt className="sm:w-28 shrink-0 text-xs text-text-tertiary">{label}</dt>
    <dd className="flex-1 min-w-0 text-sm text-text-secondary break-words">{children}</dd>
  </div>
);

const Warning = ({ warning }) => {
  const Icon = warning.level === 'info' ? Info : AlertTriangle;
  const view = toneView(warning.level);
  return (
    <li
      className="flex items-start gap-2 p-2 rounded-lg bg-surface-raised"
      data-testid={`exposure-warning-${warning.id}`}
    >
      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${view.text}`} aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-sm text-text-primary break-words">{warning.message}</p>
        {warning.hint && (
          <p className="text-xs text-text-tertiary mt-0.5 break-words">
            <span className="text-accent">→</span> {warning.hint}
          </p>
        )}
      </div>
    </li>
  );
};

const NetworkExposureWidget = () => {
  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => apiJson('/api/system/exposure', { signal }),
    { intervalMs: 60_000 }
  );
  const reach = data && reachLabel(data.reachable);
  const tls = data && tlsLabel(data.tls);

  return (
    <section className="card" aria-label="Network exposure" data-testid="exposure-widget">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
          <Network className="w-4 h-4 text-accent" aria-hidden="true" />
          Network Exposure
        </h3>
        <button
          type="button"
          className="btn btn-secondary text-xs inline-flex items-center gap-1.5"
          onClick={refetch}
          disabled={loading}
          data-testid="exposure-refresh"
          title="Check again"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {!data && !error && (
        <p className="text-sm text-text-secondary flex items-center gap-2">
          <Loader className="w-4 h-4 animate-spin text-warning" />
          Checking...
        </p>
      )}

      {error && (
        <p className="text-xs text-warning mb-2" data-testid="exposure-error">
          {data ? 'Showing the last report; the latest check failed: ' : 'Could not check: '}
          {error.message}
        </p>
      )}

      {data && (
        <>
          <dl>
            <Row label="Listening" testId="exposure-bind">
              <span className="font-mono">{bindLabel(data.bind)}</span>
            </Row>
            <Row label="Reachable" testId="exposure-reach">
              <Pill tone={reach.tone} testId="exposure-reach-label">
                {reach.text}
              </Pill>
              {data.reachable.interfaces.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-xs font-mono">
                  {data.reachable.interfaces.map(i => (
                    <li key={`${i.name}-${i.address}`}>
                      {kindLabel(i.kind)} · {i.name} · {i.address}
                    </li>
                  ))}
                </ul>
              )}
            </Row>
            <Row label="HTTPS" testId="exposure-tls">
              <Pill tone={tls.tone} testId="exposure-tls-label">
                {tls.text}
              </Pill>
              {data.tls.tailscaleUrl && (
                <a
                  href={data.tls.tailscaleUrl}
                  className="ml-2 text-xs text-accent hover:underline break-all"
                  target="_blank"
                  rel="noreferrer"
                  data-testid="exposure-tls-url"
                >
                  {data.tls.tailscaleUrl}
                </a>
              )}
            </Row>
            <Row label="Sign-in" testId="exposure-auth">
              {authLabel(data.auth)}
            </Row>
            <Row label="Federation" testId="exposure-federation">
              {data.federation.enabled
                ? `On · ${data.federation.mode} · auth ${data.federation.authMode}`
                : 'Off'}
            </Row>
          </dl>

          {data.warnings.length > 0 ? (
            <ul className="mt-3 space-y-2" data-testid="exposure-warnings">
              {data.warnings.map(w => (
                <Warning key={w.id} warning={w} />
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-xs text-success" data-testid="exposure-no-warnings">
              No exposure warnings.
            </p>
          )}

          <Link
            to="/settings/general"
            className="mt-3 inline-block text-xs text-accent hover:underline"
            data-testid="exposure-settings-link"
          >
            Tailscale HTTPS in Settings › General
          </Link>
        </>
      )}
    </section>
  );
};

export default NetworkExposureWidget;
