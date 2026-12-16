import { useCallback, useEffect, useState } from 'react';
import { Download, Megaphone, Package, PenLine, RefreshCw, Undo2 } from 'lucide-react';
import toast from 'react-hot-toast';
import NavIcon from '../NavIcon';
import { EmptyState, LoadError, Spinner, confirm } from '../ui';
import { apiJson } from '../../utils/api';
import {
  TIER_LABELS,
  matchesSearch,
  ownReview,
  pluginTitle,
  shortKey,
  signerLabel,
  stars,
  summaryLines,
  viaLabel,
} from '../../lib/pluginDirectory.js';
import ListingInstallModal from './ListingInstallModal';
import ReviewModal from './ReviewModal';
import PublishListingModal from './PublishListingModal';
import OwnStatementsCard from './OwnStatementsCard';

const formatTime = iso => (iso ? new Date(iso).toLocaleString() : 'never');

// A plugin action's reply; a failed request resolves to its error body with success false
const directoryAction = (path, body) =>
  apiJson(path, { method: 'POST', body }).catch(err => ({
    ...err.data,
    success: false,
    error: err.message,
  }));

// Where plugins are found (ADR 0023): the catalog shipped with void-server and listings signed by you and by
// your peers, each with who signed it and how it reached you, plus signed reviews grouped by trust.
const DiscoverPluginsTab = ({ installing, handleCatalogInstall, onInstalled, onScanWarnings }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [installTarget, setInstallTarget] = useState(null); // { plugin, listing }
  const [reviewTarget, setReviewTarget] = useState(null); // plugin
  const [listingDraft, setListingDraft] = useState(null); // initial fields, or {}

  const load = useCallback(async () => {
    setError(null);
    const result = await apiJson('/api/plugins/directory').catch(err => ({ failed: err }));
    if (result.failed) setError(result.failed);
    else setData(result);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    const result = await directoryAction('/api/plugins/directory/refresh');
    setRefreshing(false);
    if (!result.success) return toast.error(result.error || 'Could not ask peers');
    const results = Object.values(result.peers || {});
    const total = field => results.reduce((n, p) => n + (p[field] || 0), 0);
    const refused = total('refused');
    toast.success(
      results.length
        ? `Asked ${results.length} peer(s): ${total('received')} new statement(s)${
            refused ? `, ${refused} over peers' quotas` : ''
          }`
        : 'No verified or trusted peer with a direct address to ask'
    );
    load();
  };

  const installListing = async confirmation => {
    setBusy(true);
    const result = await directoryAction('/api/plugins/directory/install', {
      cid: installTarget.listing.cid,
      confirm: confirmation,
    });
    setBusy(false);
    onScanWarnings(result);
    if (!result.success) return toast.error(result.error || 'Install failed');
    if (result.newVersion) toast.success(result.message);
    setInstallTarget(null);
    onInstalled(result);
    load();
  };

  const submitReview = async fields => {
    setBusy(true);
    const result = await directoryAction('/api/plugins/directory/reviews', {
      name: reviewTarget.name,
      repository: reviewTarget.repository,
      ...fields,
    });
    setBusy(false);
    if (!result.success) return toast.error(result.error || 'Could not sign the review');
    toast.success('Review signed');
    setReviewTarget(null);
    load();
  };

  const submitListing = async fields => {
    setBusy(true);
    const result = await directoryAction('/api/plugins/directory/listings', fields);
    setBusy(false);
    onScanWarnings(result);
    if (!result.success) return toast.error(result.error || 'Could not sign the listing');
    toast.success(`Listing of ${result.statement.subject.name} ${result.statement.version} signed`);
    setListingDraft(null);
    load();
  };

  const retract = async (statement, what) => {
    const ok = await confirm({
      title: `Retract your ${what}?`,
      body: 'A signed retraction is added and shared with peers. The original stays in the history: nothing signed is deleted.',
      confirmLabel: 'Retract',
      danger: true,
    });
    if (!ok) return;
    const result = await directoryAction(`/api/plugins/directory/retract/${statement.cid}`, {});
    if (!result.success) return toast.error(result.error || 'Could not retract');
    toast.success(`${what[0].toUpperCase()}${what.slice(1)} retracted`);
    load();
  };

  const installCatalog = async plugin => {
    const ok = await confirm({
      title: `Install ${pluginTitle(plugin)}?`,
      body: `Source: the catalog shipped with void-server (${plugin.repository}), by ${plugin.catalog.author || 'unknown'}. The latest release is downloaded and scanned; the capabilities it asks for are shown on the Installed tab. Its server code runs inside void-server.`,
      confirmLabel: 'Install',
    });
    if (ok) handleCatalogInstall({ name: plugin.name });
  };

  if (error && !data) {
    return <LoadError title="Could not load the plugin directory" error={error} onRetry={load} />;
  }
  if (!data) {
    return (
      <div className="card text-center py-12">
        <Spinner size={32} inline className="mb-4 text-text-secondary" />
        <p className="text-text-secondary">Loading the plugin directory...</p>
      </div>
    );
  }

  const plugins = data.plugins.filter(p => matchesSearch(p, search));

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-text-secondary">
            {data.canSign ? (
              <>
                Signing as wallet <code>{shortKey(data.author)}</code>
              </>
            ) : (
              data.reason
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={refresh}
              disabled={!data.federation || refreshing}
              title={data.federation ? undefined : 'The federation feature is off'}
              className="btn btn-secondary flex items-center gap-2 touch-target disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              Ask peers
            </button>
            <button
              onClick={() => setListingDraft({})}
              disabled={!data.canSign}
              className="btn btn-secondary flex items-center gap-2 touch-target disabled:opacity-50"
            >
              <Megaphone className="w-4 h-4" />
              Publish a listing
            </button>
          </div>
        </div>
        <p className="text-xs text-text-tertiary">
          Listings and reviews are signed statements, shared with your verified and trusted peers
          and pulled from theirs every 6 hours. Last asked: {formatTime(data.lastPull)}.
          {!data.federation && ' The federation feature is off, so peers are not asked.'}
        </p>
        <label className="block">
          <span className="sr-only">Search plugins</span>
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by name, repository or description"
            className="form-input"
          />
        </label>
      </div>

      {plugins.length === 0 && (
        <div className="card">
          <EmptyState
            icon={Package}
            title={search ? 'No plugin matches' : 'Nothing listed yet'}
            hint={
              search
                ? 'Try another search.'
                : 'Ask your peers, or publish a listing of a plugin you trust.'
            }
          />
        </div>
      )}

      {plugins.map(plugin => (
        <PluginCard
          key={plugin.key}
          plugin={plugin}
          canSign={data.canSign}
          installing={installing}
          onInstallCatalog={() => installCatalog(plugin)}
          onInstallListing={listing => setInstallTarget({ plugin, listing })}
          onReview={() => setReviewTarget(plugin)}
          onVouch={listing =>
            setListingDraft({
              archive: listing.archive,
              repository: plugin.repository,
              category: listing.category,
            })
          }
          onRetract={retract}
        />
      ))}

      <OwnStatementsCard data={data} onChanged={load} />

      {installTarget && (
        <ListingInstallModal
          plugin={installTarget.plugin}
          listing={installTarget.listing}
          installing={busy}
          onClose={() => setInstallTarget(null)}
          onConfirm={installListing}
        />
      )}
      {reviewTarget && (
        <ReviewModal
          plugin={reviewTarget}
          previous={ownReview(reviewTarget)}
          defaultVersion={
            reviewTarget.installed?.version ||
            reviewTarget.listings[0]?.version ||
            reviewTarget.catalog?.version
          }
          saving={busy}
          onClose={() => setReviewTarget(null)}
          onSubmit={submitReview}
        />
      )}
      {listingDraft && (
        <PublishListingModal
          initial={listingDraft}
          saving={busy}
          onClose={() => setListingDraft(null)}
          onSubmit={submitListing}
        />
      )}
    </div>
  );
};

const PluginCard = ({
  plugin,
  canSign,
  installing,
  onInstallCatalog,
  onInstallListing,
  onReview,
  onVouch,
  onRetract,
}) => {
  const icon = plugin.catalog?.icon || plugin.listings[0]?.icon || 'box';
  const description = plugin.catalog?.description || plugin.listings[0]?.description || '';
  const installed = Boolean(plugin.installed);
  const mine = ownReview(plugin);

  return (
    <div className="card space-y-4" data-testid={`directory-${plugin.name}`}>
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 shrink-0 rounded-lg bg-background flex items-center justify-center">
          <NavIcon name={icon} className="w-6 h-6 text-primary" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-text-primary">{pluginTitle(plugin)}</h3>
            {installed && (
              <span className="badge badge-success">installed {plugin.installed.version}</span>
            )}
          </div>
          <a
            href={plugin.repository}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-text-tertiary break-all hover:text-primary"
          >
            {plugin.repository}
          </a>
          {description && <p className="text-sm text-text-secondary mt-1">{description}</p>}
        </div>
      </div>

      <div>
        <h4 className="text-xs uppercase tracking-wide text-text-tertiary mb-2">Sources</h4>
        <ul className="space-y-2">
          {plugin.catalog && (
            <li className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-3">
              <div className="text-sm">
                <span className="text-text-primary">Shipped catalog</span>{' '}
                <span className="badge badge-info">void-server</span>
                <p className="text-xs text-text-tertiary">
                  by {plugin.catalog.author || 'unknown'}
                  {plugin.catalog.version && ` · pinned ${plugin.catalog.version}`}
                </p>
              </div>
              {!installed && (
                <button
                  onClick={onInstallCatalog}
                  disabled={installing === plugin.name}
                  className="btn btn-primary flex items-center gap-2 touch-target"
                >
                  {installing === plugin.name ? (
                    <Spinner size={16} inline />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  Install
                </button>
              )}
            </li>
          )}
          {plugin.listings.map(listing => (
            <li
              key={listing.cid}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-3"
            >
              <div className="text-sm min-w-0">
                <span className="text-text-primary">Listing by {signerLabel(listing)}</span>{' '}
                {!listing.own && (
                  <span className="badge badge-secondary">{TIER_LABELS[listing.tier]}</span>
                )}
                <p className="text-xs text-text-tertiary">
                  {listing.version} · {viaLabel(listing)} · {listing.capabilities.length} capabilit
                  {listing.capabilities.length === 1 ? 'y' : 'ies'}
                  {listing.unknownCapabilities.length > 0 &&
                    ` (${listing.unknownCapabilities.length} unknown here)`}
                </p>
                {listing.note && (
                  <p className="text-xs text-text-secondary mt-1 whitespace-pre-wrap">
                    “{listing.note}”
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {listing.own ? (
                  <button
                    onClick={() => onRetract(listing, 'listing')}
                    className="btn btn-secondary flex items-center gap-2 touch-target"
                  >
                    <Undo2 className="w-4 h-4" />
                    Retract
                  </button>
                ) : (
                  canSign && (
                    <button
                      onClick={() => onVouch(listing)}
                      className="btn btn-secondary flex items-center gap-2 touch-target"
                      title="Sign your own listing of this release"
                    >
                      <Megaphone className="w-4 h-4" />
                      Vouch
                    </button>
                  )
                )}
                {(!installed || listing.update) && (
                  <button
                    onClick={() => onInstallListing(listing)}
                    className="btn btn-primary flex items-center gap-2 touch-target"
                  >
                    <Download className="w-4 h-4" />
                    {listing.update ? 'Update…' : 'Install…'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h4 className="text-xs uppercase tracking-wide text-text-tertiary">
            Reviews{plugin.reviews.length > 0 && ` (${plugin.reviews.length})`}
          </h4>
          {canSign && (
            <button
              onClick={onReview}
              className="btn btn-secondary flex items-center gap-2 touch-target"
            >
              <PenLine className="w-4 h-4" />
              {mine ? 'Replace your review' : 'Write a review'}
            </button>
          )}
        </div>
        {plugin.summary.length > 0 && (
          <p className="text-sm text-text-secondary mb-2" data-testid="review-summary">
            {summaryLines(plugin.summary).join(' · ')}
          </p>
        )}
        {plugin.reviews.length === 0 ? (
          <p className="text-sm text-text-tertiary">No reviews yet.</p>
        ) : (
          <ul className="space-y-3">
            {plugin.reviews.map(review => (
              <li key={review.cid} className="text-sm border-l-2 border-border pl-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-warning" aria-label={`${review.rating} of 5`}>
                    {stars(review.rating)}
                  </span>
                  <span className="text-text-primary">{signerLabel(review)}</span>
                  {!review.own && (
                    <span className="badge badge-secondary">{TIER_LABELS[review.tier]}</span>
                  )}
                  <span className="text-xs text-text-tertiary">
                    {review.version} · {new Date(review.createdAt).toLocaleDateString()}
                    {review.earlier > 0 && ` · replaces ${review.earlier} earlier`}
                  </span>
                  {review.own && (
                    <button
                      onClick={() => onRetract(review, 'review')}
                      className="btn btn-secondary text-xs flex items-center gap-1 touch-target"
                    >
                      <Undo2 className="w-3 h-3" />
                      Retract
                    </button>
                  )}
                </div>
                {!review.own && <p className="text-xs text-text-tertiary">{viaLabel(review)}</p>}
                {review.counted === false && (
                  <p className="text-xs text-text-tertiary">
                    Not in the summary: a newer review came from the same server, and one server
                    counts once.
                  </p>
                )}
                <p className="text-text-secondary whitespace-pre-wrap mt-1">{review.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

export default DiscoverPluginsTab;
