import React, { useMemo } from 'react';
import { Braces, Download, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
// eslint-disable-next-line no-restricted-imports -- downloads the OpenAPI document as a file
import { apiFetch, apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { useSessionState } from '../../hooks/useSessionState';
import { CopyButton, EmptyState, Spinner } from '../ui';
import { curlFor, filterOptions, filterRoutes, OWNER_KEY_VAR } from '../../lib/apiExplorer';

const METHOD_BADGES = {
  GET: 'badge-info',
  POST: 'badge-success',
  PUT: 'badge-warning',
  PATCH: 'badge-warning',
  DELETE: 'badge-danger',
};

const AUTH_BADGES = { public: 'badge-success', owner: 'badge-secondary' };

const NO_FILTERS = { query: '', source: '', method: '', auth: '' };

const SELECTS = [
  { field: 'source', label: 'Source', any: 'All sources' },
  { field: 'method', label: 'Method', any: 'All methods' },
  { field: 'auth', label: 'Access', any: 'Any access' },
];

const inputClass =
  'w-full px-3 py-2 rounded-lg border bg-surface border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-primary';

// Saves GET /api/system/openapi.json (fetched with the owner key) as a file
const downloadOpenApi = async () => {
  const res = await apiFetch('/api/system/openapi.json');
  if (!res.ok) return toast.error(`OpenAPI document: ${res.statusText || res.status}`);
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'openapi.json';
  link.click();
  URL.revokeObjectURL(url);
};

const RouteRow = ({ route, origin }) => {
  const curl = curlFor(route, origin);
  const label = `${route.method} ${route.path}`;
  return (
    <li className="p-3 space-y-1.5 min-w-0" data-testid="api-route">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <span className={`badge ${METHOD_BADGES[route.method] || 'badge-secondary'} font-mono`}>
          {route.method}
        </span>
        <code className="font-mono text-sm text-text-primary break-all min-w-0">{route.path}</code>
      </div>
      {route.summary && <p className="text-sm text-text-secondary break-words">{route.summary}</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-text-tertiary">
        <span className={`badge ${AUTH_BADGES[route.auth] || 'badge-info'}`}>{route.auth}</span>
        <span className="break-all">{route.source}</span>
        {route.method !== 'GET' && (
          <span>
            {route.bodyLimit === 'route'
              ? 'body read by the route'
              : `JSON body ≤ ${route.bodyLimit}`}
          </span>
        )}
      </div>
      {curl && (
        <details className="text-xs">
          <summary className="cursor-pointer text-primary w-fit rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            curl
          </summary>
          <div className="mt-2 flex items-start gap-2 min-w-0">
            <pre className="flex-1 min-w-0 whitespace-pre-wrap break-all font-mono p-2 rounded bg-surface-raised text-text-primary">
              {curl}
            </pre>
            <CopyButton text={curl} label={`Copy curl for ${label}`} success="curl copied" />
          </div>
        </details>
      )}
    </li>
  );
};

// Settings › API: every route of the running server (GET /api/system/routes), searchable and filterable,
// with curl examples and the OpenAPI document.
const ApiExplorer = () => {
  const { data, error, loading, refetch } = useVisibleRefetch(signal =>
    apiJson('/api/system/routes', { signal })
  );
  const [filters, setFilters] = useSessionState('api-explorer:filters', NO_FILTERS);
  const routes = useMemo(() => data?.routes || [], [data]);
  const shown = useMemo(
    () => filterRoutes(routes, { ...NO_FILTERS, ...filters }),
    [routes, filters]
  );
  const setFilter = (field, value) => setFilters(current => ({ ...current, [field]: value }));
  const origin = window.location.origin;

  return (
    <div className="card space-y-4 min-w-0" data-testid="api-explorer">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex-1 min-w-[16rem]">
          <h3 className="text-lg font-medium text-text-primary flex items-center gap-2">
            <Braces className="w-5 h-5" />
            API explorer
          </h3>
          <p className="text-sm text-text-secondary mt-1">
            Every route the running server answers, read from its router, with who may call it. The
            curl examples use <code className="font-mono">{OWNER_KEY_VAR}</code>: set it from{' '}
            <code className="font-mono">data/.owner-key</code> in your shell first.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={refetch}
            disabled={loading}
            className="btn btn-secondary flex items-center gap-2"
            data-testid="api-refresh-button"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
          <button
            type="button"
            onClick={downloadOpenApi}
            className="btn btn-secondary flex items-center gap-2"
            data-testid="api-openapi-download"
          >
            <Download size={16} />
            OpenAPI
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="min-w-0">
          <label className="form-label" htmlFor="api-search">
            Search
          </label>
          <input
            id="api-search"
            type="search"
            value={filters.query}
            onChange={e => setFilter('query', e.target.value)}
            placeholder="Path or summary"
            className={inputClass}
            data-testid="api-search-input"
          />
        </div>
        {SELECTS.map(({ field, label, any }) => (
          <div key={field} className="min-w-0">
            <label className="form-label" htmlFor={`api-filter-${field}`}>
              {label}
            </label>
            <select
              id={`api-filter-${field}`}
              value={filters[field]}
              onChange={e => setFilter(field, e.target.value)}
              className={inputClass}
              data-testid={`api-filter-${field}`}
            >
              <option value="">{any}</option>
              {filterOptions(routes, field).map(value => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <p className="text-sm text-text-tertiary" aria-live="polite" data-testid="api-route-count">
        {loading && !data ? 'Loading routes…' : `${shown.length} of ${routes.length} routes`}
      </p>

      {error && !data && (
        <p className="text-sm text-error">Could not load routes: {error.message}</p>
      )}

      {loading && !data ? (
        <Spinner center label="Loading routes" />
      ) : shown.length === 0 ? (
        <EmptyState
          compact
          icon={Braces}
          title="No routes match"
          hint="Clear a filter or the search."
        />
      ) : (
        <ul
          className="divide-y divide-border rounded-lg border border-border min-w-0"
          data-testid="api-route-list"
        >
          {shown.map(route => (
            <RouteRow key={`${route.method} ${route.path}`} route={route} origin={origin} />
          ))}
        </ul>
      )}
    </div>
  );
};

export default ApiExplorer;
