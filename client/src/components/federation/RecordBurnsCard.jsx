import { useState } from 'react';
import { Flame } from 'lucide-react';
import toast from 'react-hot-toast';
import FederationCard from './FederationCard';
import { confirm, CustomSelect, ToggleSwitch } from '../ui';
import { apiJson } from '../../utils/api';
import { burnSettingsProblem, KIND_LABELS, KINDS, NETWORKS, tokenLabel } from './burnView.js';

const FIELD = 'form-input block w-full text-sm mt-1 min-h-[44px] sm:min-h-0';
const SELECT = 'mt-1 [&>[role=combobox]]:min-h-[44px] sm:[&>[role=combobox]]:min-h-0';
const NETWORK_OPTIONS = NETWORKS.map(value => ({ value, label: value }));

// Record burns (ADR 0027): turning burning on (it ships off; it spends real tokens), verification, the network and
// mint burns count on, and the minimum per kind of record. `overview` is GET /api/federation/records/burns/settings;
// remounted by the panel when the saved settings change, so the form starts from what is saved.
const RecordBurnsCard = ({ overview, onSaved }) => {
  const { settings, rpc, wallet } = overview;
  const [burning, setBurning] = useState(settings.burning);
  const [verify, setVerify] = useState(settings.verify);
  const [network, setNetwork] = useState(settings.network);
  const [mint, setMint] = useState(settings.mint);
  const [amounts, setAmounts] = useState(settings.amounts);
  const [saving, setSaving] = useState(false);
  const draft = { burning, verify, network, mint, amounts };
  const problem = burnSettingsProblem(draft);
  const token = tokenLabel(mint);

  const turnBurning = async on => {
    if (!on) {
      setBurning(false);
      return;
    }
    const ok = await confirm({
      title: 'Allow burning tokens?',
      body: `With burning on, a record's history offers Burn ${token}. Each burn destroys real tokens from the wallet that signed the record, on ${network}, and cannot be undone. Every burn still shows the exact amount, mint, wallet and network and asks you to confirm it. Check the amounts below before you burn on mainnet.`,
      confirmLabel: 'Allow burning',
      danger: true,
    });
    if (ok) setBurning(true);
  };

  const save = async e => {
    e.preventDefault();
    if (problem || saving) return;
    setSaving(true);
    const saved = await apiJson('/api/federation/records/burns/settings', {
      method: 'PUT',
      body: draft,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!saved) return;
    toast.success('Burn settings saved');
    onSaved();
  };

  return (
    <FederationCard title="Record burns" icon={Flame}>
      <form onSubmit={save} className="space-y-4" data-testid="record-burns-form">
        <p className="text-sm text-void-fg-secondary">
          Burning {token} for a published record is a public, verifiable signal of intent: the burn
          is a Solana transaction whose memo names the record, signed by its author. Peers rank
          records by verified burns; an unburned record stays valid and ranks lower.
        </p>
        <div className="flex flex-wrap gap-6">
          <ToggleSwitch
            label="Burning"
            enabled={burning}
            onChange={turnBurning}
            testId="record-burns-burning"
          />
          <ToggleSwitch
            label="Find and verify burns"
            enabled={verify}
            onChange={setVerify}
            testId="record-burns-verify"
          />
        </div>
        <ul className="text-xs text-void-fg-muted space-y-1" data-testid="record-burns-status">
          <li>
            Solana RPC:{' '}
            {rpc.network === null
              ? 'could not be read (burns are checked again later)'
              : rpc.matches
                ? `on ${rpc.network}`
                : `on ${rpc.network}, but burns count on ${settings.network}; nothing is verified until they match`}
          </li>
          {!wallet.available && <li className="text-warning">{wallet.reason}</li>}
          {burning && settings.network === 'mainnet-beta' && (
            <li className="text-warning">Burning on mainnet spends real {token}.</li>
          )}
        </ul>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <span className="text-xs text-void-fg-secondary">Network burns count on</span>
            <CustomSelect
              id="record-burns-network"
              label="Network burns count on"
              options={NETWORK_OPTIONS}
              value={network}
              onChange={setNetwork}
              className={SELECT}
              testId="record-burns-network"
            />
          </div>
          <label className="text-xs text-void-fg-secondary">
            Token mint
            <input
              className={`${FIELD} font-mono`}
              value={mint}
              onChange={e => setMint(e.target.value.trim())}
              spellCheck={false}
            />
          </label>
        </div>
        <fieldset>
          <legend className="text-xs text-void-fg-secondary">
            Minimum burn per record (whole {token}); a burn under it still shows but ranks lower
          </legend>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {KINDS.map(kind => (
              <label key={kind} className="text-xs text-void-fg-secondary">
                {KIND_LABELS[kind]}
                <input
                  className={FIELD}
                  inputMode="decimal"
                  value={amounts[kind]}
                  onChange={e => setAmounts(current => ({ ...current, [kind]: e.target.value }))}
                  data-testid={`record-burns-amount-${kind}`}
                />
              </label>
            ))}
          </div>
        </fieldset>
        {problem && (
          <p className="text-sm text-error" role="alert">
            {problem}
          </p>
        )}
        <button
          type="submit"
          disabled={Boolean(problem) || saving}
          className="btn btn-primary min-h-[44px] sm:min-h-0 disabled:opacity-50"
          data-testid="record-burns-save"
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
      </form>
    </FederationCard>
  );
};

export default RecordBurnsCard;
