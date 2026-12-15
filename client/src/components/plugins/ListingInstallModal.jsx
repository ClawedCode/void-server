import { useId, useState } from 'react';
import { AlertTriangle, Download, ShieldCheck } from 'lucide-react';
import { CopyButton, Modal, Spinner } from '../ui';
import {
  TIER_LABELS,
  confirmationFor,
  describeCapabilities,
  pluginTitle,
  signerLabel,
  viaLabel,
} from '../../lib/pluginDirectory.js';

// Install a plugin from a signed listing, or update one installed from a listing: source, signer and
// capabilities are shown (for an update, the ones the installed version does not have first and marked),
// and nothing happens until the owner ticks the box and presses the button (the server checks the same
// fields again).
const ListingInstallModal = ({ plugin, listing, installing, onClose, onConfirm }) => {
  const [checked, setChecked] = useState(false);
  const checkboxId = useId();
  const update = Boolean(listing.update);
  const added = update ? listing.addedCapabilities || [] : [];
  const capabilities = describeCapabilities(listing.capabilities, added);
  const verb = update ? 'Update' : 'Install';

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={
        update
          ? `Update ${pluginTitle(plugin)} from ${plugin.installed.version} to ${listing.version}?`
          : `Install ${pluginTitle(plugin)} ${listing.version}?`
      }
      icon={<ShieldCheck className="w-5 h-5" />}
      testId="listing-install-modal"
      footer={
        <>
          <button onClick={onClose} className="btn btn-secondary touch-target">
            Cancel
          </button>
          <button
            onClick={() => onConfirm(confirmationFor(plugin.name, listing))}
            disabled={!checked || installing}
            className="btn btn-primary flex items-center gap-2 touch-target disabled:opacity-50"
            data-testid="listing-install-confirm"
          >
            {installing ? <Spinner size={16} inline /> : <Download className="w-4 h-4" />}
            {installing ? `${verb === 'Update' ? 'Updating' : 'Installing'}...` : verb}
          </button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <section>
          <h3 className="font-medium text-text-primary mb-1">Source</h3>
          <p className="text-text-secondary">
            Listing signed by <span className="text-text-primary">{signerLabel(listing)}</span>{' '}
            {!listing.own && (
              <span className="badge badge-secondary">{TIER_LABELS[listing.tier]}</span>
            )}
          </p>
          {!listing.own && (
            <p className="text-text-secondary mt-1 break-all">
              Signer: <code>{listing.author}</code>
            </p>
          )}
          <p className="text-text-secondary mt-1">{viaLabel(listing)}</p>
          {listing.note && (
            <blockquote className="mt-2 border-l-2 border-border pl-3 text-text-secondary whitespace-pre-wrap">
              {listing.note}
            </blockquote>
          )}
        </section>

        <section>
          <h3 className="font-medium text-text-primary mb-1">Code</h3>
          <p className="text-text-secondary break-all">
            Repository:{' '}
            <a href={plugin.repository} target="_blank" rel="noreferrer" className="text-primary">
              {plugin.repository}
            </a>
          </p>
          <p className="text-text-secondary break-all">Archive: {listing.archive}</p>
          <p className="text-text-secondary break-all flex items-center gap-2">
            <span>
              SHA-256: <code>{listing.sha256}</code>
            </span>
            <CopyButton text={listing.sha256} label="Copy SHA-256" />
          </p>
          <p className="text-xs text-text-tertiary mt-1">
            The archive must hash to this value and pass the hidden-content scan, and its manifest
            must name this plugin and version, or the {verb.toLowerCase()} is refused.
          </p>
        </section>

        <section>
          <h3 className="font-medium text-text-primary mb-1">
            Capabilities it asks for ({capabilities.length})
          </h3>
          {added.length > 0 && (
            <p className="text-warning mb-2" data-testid="listing-added-capabilities">
              This version asks for {added.length} capabilit{added.length === 1 ? 'y' : 'ies'} the
              installed one does not have: {added.join(', ')}.
            </p>
          )}
          {capabilities.length === 0 ? (
            <p className="text-text-secondary">None: it gets no void-server services.</p>
          ) : (
            <ul className="space-y-1" data-testid="listing-capabilities">
              {capabilities.map(c => (
                <li key={c.name} className="flex flex-wrap items-baseline gap-2">
                  <code className={c.sensitive ? 'text-warning' : 'text-text-primary'}>
                    {c.name}
                  </code>
                  <span className="text-text-secondary">{c.info}</span>
                  {c.added && <span className="badge badge-warning">new</span>}
                  {c.sensitive && <span className="badge badge-warning">wide reach</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-text-tertiary mt-2">
            A plugin that asks for anything more than this list is refused.
          </p>
        </section>

        <div className="flex gap-2 rounded border border-warning/40 bg-warning/10 p-3 text-text-secondary">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-warning" aria-hidden="true" />
          <p>
            A plugin's server code runs inside void-server with its access to your files and
            network. Capabilities name the services void-server hands it; they are not a sandbox.
            Install only code whose source and signer you trust.
          </p>
        </div>

        <label htmlFor={checkboxId} className="flex items-start gap-3 cursor-pointer touch-target">
          <input
            id={checkboxId}
            type="checkbox"
            checked={checked}
            onChange={e => setChecked(e.target.checked)}
            className="mt-1"
            data-testid="listing-install-ack"
          />
          <span className="text-text-primary">
            I checked the source, the signer and the capabilities, and I want to{' '}
            {verb.toLowerCase()} this plugin.
          </span>
        </label>
      </div>
    </Modal>
  );
};

export default ListingInstallModal;
