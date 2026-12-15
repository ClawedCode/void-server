import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Settings } from 'lucide-react';
import toast from 'react-hot-toast';
import FederationCard from './FederationCard';
import { CustomSelect } from '../ui';
import { apiJson } from '../../utils/api';
import { MIB, settingsProblem } from './recordsView';

const MODE_OPTIONS = [
  { value: 'trusted', label: 'Trusted peers' },
  { value: 'verified', label: 'Verified and trusted peers' },
  { value: 'off', label: 'Off' },
];

const FIELD = 'form-input block w-full text-sm mt-1 min-h-[44px] sm:min-h-0';
// The select's trigger is its combobox child: 44 px tall on narrow screens, like the fields beside it
const MODE_SELECT = 'mt-1 [&>[role=combobox]]:min-h-[44px] sm:[&>[role=combobox]]:min-h-0';

// Number input text to a number; blank is NaN so it counts as a problem, not as zero
const toNumber = text => (text.trim() === '' ? NaN : Number(text));

// Remounted by the panel when the saved settings change, so the form starts from what is saved
const MirrorSettingsCard = ({ settings, onSaved }) => {
  const [mode, setMode] = useState(settings.mode);
  const [budgetMiB, setBudgetMiB] = useState(String(settings.maxBytes / MIB));
  const [perPeer, setPerPeer] = useState(String(settings.maxPerPeer));
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(settings.fetchTimeoutMs / 1000));
  const [autoPropose, setAutoPropose] = useState(settings.autoPropose === true);
  const [burnToPropose, setBurnToPropose] = useState(settings.burnToPropose === true);
  const [saving, setSaving] = useState(false);

  const draft = {
    mode,
    maxBytes: toNumber(budgetMiB) * MIB,
    maxPerPeer: toNumber(perPeer),
    fetchTimeoutMs: toNumber(timeoutSeconds) * 1000,
    autoPropose,
    burnToPropose,
  };
  const problem = settingsProblem(draft);

  const save = async e => {
    e.preventDefault();
    if (problem || saving) return;
    setSaving(true);
    const saved = await apiJson('/api/federation/records/mirror/settings', {
      method: 'PUT',
      body: draft,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!saved) return;
    toast.success('Mirror settings saved');
    onSaved();
  };

  return (
    <FederationCard title="Mirror settings" icon={Settings}>
      <form onSubmit={save} className="space-y-3" data-testid="records-settings-form">
        <div>
          <span className="text-xs text-void-fg-secondary">Whose records to mirror</span>
          <CustomSelect
            id="records-mode"
            label="Whose records to mirror"
            options={MODE_OPTIONS}
            value={mode}
            onChange={setMode}
            className={MODE_SELECT}
            testId="records-mode"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="text-xs text-void-fg-secondary">
            Storage budget (MiB)
            <input
              type="number"
              inputMode="numeric"
              className={FIELD}
              value={budgetMiB}
              onChange={e => setBudgetMiB(e.target.value)}
            />
          </label>
          <label className="text-xs text-void-fg-secondary">
            Records per peer per run
            <input
              type="number"
              inputMode="numeric"
              className={FIELD}
              value={perPeer}
              onChange={e => setPerPeer(e.target.value)}
            />
          </label>
          <label className="text-xs text-void-fg-secondary">
            Fetch timeout (seconds)
            <input
              type="number"
              inputMode="numeric"
              className={FIELD}
              value={timeoutSeconds}
              onChange={e => setTimeoutSeconds(e.target.value)}
            />
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm text-void-fg-primary min-h-[44px] sm:min-h-0 cursor-pointer">
          <input
            type="checkbox"
            className="mt-1"
            checked={autoPropose}
            onChange={e => setAutoPropose(e.target.checked)}
            data-testid="records-auto-propose"
          />
          <span>
            Propose new records from trusted peers to the memory inbox
            <span className="block text-xs text-void-fg-muted">
              Each one waits there for your review as untrusted text; nothing is added to your
              memories without approval.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm text-void-fg-primary min-h-[44px] sm:min-h-0 cursor-pointer">
          <input
            type="checkbox"
            className="mt-1"
            checked={burnToPropose}
            disabled={!autoPropose}
            onChange={e => setBurnToPropose(e.target.checked)}
            data-testid="records-burn-to-propose"
          />
          <span>
            Only propose records whose author burned $CLAWED for them
            <span className="block text-xs text-void-fg-muted">
              The burn must be verified on chain and meet the minimum in Record burns. Unburned
              records are still mirrored and can be reviewed by hand; they just rank lower.
            </span>
          </span>
        </label>
        {problem && (
          <p className="text-sm text-error" role="alert" data-testid="records-settings-problem">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={Boolean(problem) || saving}
            className="btn btn-primary min-h-[44px] sm:min-h-0 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
          <p className="text-xs text-void-fg-muted">
            How often the mirror runs is set in{' '}
            <Link
              to="/settings/jobs"
              className="inline-flex items-center min-h-11 sm:min-h-0 text-void-accent underline"
            >
              Settings, Jobs
            </Link>
            .
          </p>
        </div>
      </form>
    </FederationCard>
  );
};

export default MirrorSettingsCard;
