import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  Activity,
  Check,
  AlertTriangle,
  X,
  RefreshCw,
  EyeOff,
  Eye,
  Siren,
  PowerOff,
} from 'lucide-react';
import { apiJson } from '../../utils/api';
import { statusView, summaryText, versionLabel, dismissPath, methodsLabel } from './healthView';
import { Spinner } from '../ui';

const STATUS_ICONS = { ok: Check, warn: AlertTriangle, fail: X, disabled: PowerOff };

const StatusPill = ({ status, label, testId }) => {
  const view = statusView(status);
  const Icon = STATUS_ICONS[status] || X;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium ${view.bg} ${view.text}`}
      data-testid={testId}
    >
      <Icon className="w-3.5 h-3.5" />
      {label || view.label}
    </span>
  );
};

// Plugin load failures arrive as [{ name, reason }]; other details are not shown.
const DetailList = ({ details }) => {
  if (!Array.isArray(details) || !details.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-text-tertiary font-mono">
      {details.map(d => (
        <li key={d.name} className="break-words">
          {d.name}: {d.reason}
        </li>
      ))}
    </ul>
  );
};

const SubsystemRow = ({ subsystem, busy, onToggleDismiss }) => {
  const { id, label, status, message, hint, details, dismissed } = subsystem;
  return (
    <li
      className={`p-3 rounded-lg bg-surface-raised flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3 ${dismissed || status === 'disabled' ? 'opacity-60' : ''}`}
      data-testid={`system-health-row-${id}`}
    >
      <div className="sm:w-40 shrink-0 flex items-center justify-between sm:block">
        <p className="text-sm font-medium text-text-primary">{label}</p>
        <StatusPill
          status={status}
          label={dismissed ? 'Dismissed' : undefined}
          testId={`system-health-status-${id}`}
        />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm text-text-secondary break-words">{message}</p>
        {status === 'disabled' && (
          <Link
            to="/settings/features"
            className="text-xs text-accent hover:underline"
            data-testid={`system-health-features-${id}`}
          >
            Settings › Features
          </Link>
        )}
        {status !== 'ok' && hint && (
          <p className="text-xs text-text-tertiary mt-1 break-words">
            <span className="text-accent">→</span> {hint}
          </p>
        )}
        <DetailList details={details} />
      </div>
      {status === 'warn' && (
        <button
          type="button"
          className="btn btn-secondary text-xs inline-flex items-center gap-1.5 self-start shrink-0"
          onClick={() => onToggleDismiss(subsystem)}
          disabled={busy}
          data-testid={`system-health-${dismissed ? 'restore' : 'dismiss'}-${id}`}
          title={
            dismissed ? 'Show this warning again' : 'Hide this warning until its message changes'
          }
        >
          {dismissed ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          {dismissed ? 'Restore' : 'Dismiss'}
        </button>
      )}
    </li>
  );
};

const SystemHealthCard = () => {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [openIncidents, setOpenIncidents] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    // Open incident count (Logs → Incidents); hidden when it cannot be read
    apiJson('/api/incidents').then(
      data => setOpenIncidents(data.open.length),
      () => setOpenIncidents(null)
    );
    const data = await apiJson('/api/system/health').catch(err => {
      setError(err.message);
      toast.error(`Health check failed: ${err.message}`);
      return null;
    });
    if (data) {
      setReport(data);
      setError(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggleDismiss = async subsystem => {
    setBusyId(subsystem.id);
    const method = subsystem.dismissed ? 'DELETE' : 'POST';
    const data = await apiJson(dismissPath(subsystem.id), { method }).catch(err => {
      toast.error(
        `Could not ${subsystem.dismissed ? 'restore' : 'dismiss'} ${subsystem.label}: ${err.message}`
      );
      return null;
    });
    if (data?.report) setReport(data.report);
    setBusyId(null);
  };

  const subsystems = report?.subsystems || [];

  return (
    <div className="card" data-testid="system-health-card">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
          <Activity className="w-4 h-4 text-accent" />
          System Health
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {report && (
            <StatusPill
              status={report.status}
              label={summaryText(report)}
              testId="system-health-overall"
            />
          )}
          <button
            type="button"
            className="btn btn-secondary text-xs inline-flex items-center gap-1.5"
            onClick={load}
            disabled={loading}
            data-testid="system-health-refresh"
            title="Run every health check again"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {!report && loading && (
        <p
          className="text-sm text-text-secondary flex items-center gap-2"
          data-testid="system-health-loading"
        >
          <Spinner size={16} inline className="text-warning" />
          Checking subsystems...
        </p>
      )}

      {!report && !loading && error && (
        <div className="text-sm space-y-2" data-testid="system-health-error">
          <p className="text-error">Could not load the health report: {error}</p>
          <button
            type="button"
            className="btn btn-secondary text-xs"
            onClick={load}
            data-testid="system-health-retry"
          >
            Try again
          </button>
        </div>
      )}

      {report && !subsystems.length && (
        <p className="text-sm text-text-secondary" data-testid="system-health-empty">
          No subsystems reported.
        </p>
      )}

      {report && error && (
        <p className="text-xs text-warning mb-2" data-testid="system-health-stale">
          Showing the last report; the latest refresh failed: {error}
        </p>
      )}

      {report?.dismissalsError && (
        <p className="text-xs text-warning mb-2">{report.dismissalsError}</p>
      )}

      {subsystems.length > 0 && (
        <ul className="space-y-2" data-testid="system-health-list">
          {subsystems.map(s => (
            <SubsystemRow
              key={s.id}
              subsystem={s}
              busy={busyId === s.id}
              onToggleDismiss={toggleDismiss}
            />
          ))}
        </ul>
      )}

      {report && (
        <div className="mt-4 pt-3 border-t border-border text-xs text-text-tertiary space-y-2">
          {openIncidents !== null && (
            <Link
              to="/logs?tab=incidents"
              className={`inline-flex items-center gap-1.5 hover:underline ${openIncidents ? 'text-error' : ''}`}
              data-testid="system-health-incidents"
            >
              <Siren className="w-3.5 h-3.5" />
              {openIncidents
                ? `${openIncidents} open incident${openIncidents === 1 ? '' : 's'}`
                : 'No open incidents'}
            </Link>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono" data-testid="system-health-version">
              {versionLabel(report.version)}
            </span>
            {report.checkedAt && (
              <span>Checked {new Date(report.checkedAt).toLocaleTimeString()}</span>
            )}
          </div>
          {report.publicRoutes?.length > 0 && (
            <details data-testid="system-health-public-routes">
              <summary className="cursor-pointer hover:text-text-secondary">
                Public API routes (no owner key needed): {report.publicRoutes.length}
              </summary>
              <ul className="mt-1 space-y-0.5 font-mono">
                {report.publicRoutes.map(r => (
                  <li key={`${methodsLabel(r.methods)} ${r.pattern}`}>
                    {methodsLabel(r.methods)} {r.pattern}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
};

export default SystemHealthCard;
