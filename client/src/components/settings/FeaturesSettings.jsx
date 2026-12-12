import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { ToggleRight, RotateCcw, Lock, RefreshCw } from 'lucide-react';
import { ToggleSwitch, Spinner, confirm } from '../ui';
import { featureStore } from '../../lib/featureStore';
import { useFeatures } from '../../hooks/useFeatures';

const SOURCE_LABELS = { override: 'Set here', detected: 'Detected', default: 'Default' };

const confirmTurnOff = feature =>
  confirm({
    title: `Turn off ${feature.label}?`,
    body: (
      <>
        <p>
          Its page leaves the sidebar and the command palette, its scheduled jobs pause and its API
          answers 404 until you turn it back on.
        </p>
        <p className="mt-2">
          Nothing is deleted: everything in {feature.dataPaths.join(', ')} is kept
          {feature.id === 'wallet' ? ', including the encrypted wallet keys' : ''}.
        </p>
      </>
    ),
    confirmLabel: 'Turn off',
  });

const FeatureRow = ({ feature, busy, onChange }) => (
  <li
    className="p-3 rounded-lg bg-surface-raised flex flex-col sm:flex-row sm:items-start gap-3"
    data-testid={`feature-row-${feature.id}`}
  >
    <div className="flex-1 min-w-0">
      <ToggleSwitch
        label={feature.label}
        enabled={feature.enabled}
        disabled={busy || feature.locked}
        onChange={next => onChange(feature, next)}
        testId={`feature-toggle-${feature.id}`}
      />
      <p className="text-sm text-text-secondary mt-1">{feature.description}</p>
      <p className="text-xs text-text-tertiary mt-1 flex items-center gap-1.5">
        {feature.locked && <Lock className="w-3 h-3" aria-hidden="true" />}
        <span
          className="px-1.5 py-0.5 rounded bg-surface text-text-secondary"
          data-testid={`feature-source-${feature.id}`}
        >
          {SOURCE_LABELS[feature.source] || feature.source}
        </span>
        <span>{feature.reason}</span>
      </p>
    </div>
    {feature.overridden && !feature.locked && (
      <button
        type="button"
        className="btn btn-secondary text-xs inline-flex items-center gap-1.5 self-start shrink-0"
        onClick={() => onChange(feature, null)}
        disabled={busy}
        data-testid={`feature-reset-${feature.id}`}
        title="Forget this choice and use the detected or default setting"
      >
        <RotateCcw className="w-3.5 h-3.5" />
        Use default
      </button>
    )}
  </li>
);

/**
 * Settings › Features: switch optional features on and off (GET/PUT /api/features). Turning off a
 * feature that has data asks first and says where the data stays; nothing is ever deleted.
 */
const FeaturesSettings = () => {
  const { loaded, error, features } = useFeatures();
  const [busyId, setBusyId] = useState(null);

  const change = async (feature, enabled) => {
    if (enabled === false && feature.hasData && !(await confirmTurnOff(feature))) return;
    setBusyId(feature.id);
    const updated = await featureStore.set(feature.id, enabled).catch(err => {
      toast.error(`Could not change ${feature.label}: ${err.message}`);
      return null;
    });
    setBusyId(null);
    if (updated) toast.success(`${updated.label} is ${updated.enabled ? 'on' : 'off'}`);
  };

  return (
    <div className="card space-y-4" data-testid="features-settings">
      <div>
        <h3 className="text-lg font-medium text-text-primary flex items-center gap-2">
          <ToggleRight className="w-5 h-5" />
          Optional features
        </h3>
        <p className="text-sm text-text-secondary mt-1">
          Turn off the parts of void-server you don&apos;t use. A feature that is off disappears
          from the sidebar and the command palette, its scheduled jobs pause, its API answers 404
          and its System Health row shows Disabled. Its data is never deleted, so turning it back on
          brings everything back. Changes apply at once and are recorded in Logs › Audit.
        </p>
      </div>

      {!loaded && !error && <Spinner center label="Loading features" />}

      {!loaded && error && (
        <div className="flex items-center gap-3 text-sm text-error">
          <span>Could not load features: {error}</span>
          <button
            type="button"
            className="btn btn-secondary text-xs inline-flex items-center gap-1.5"
            onClick={() => featureStore.load()}
            data-testid="features-retry"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {loaded && (
        <ul className="space-y-2" data-testid="feature-list">
          {features.map(feature => (
            <FeatureRow
              key={feature.id}
              feature={feature}
              busy={busyId === feature.id}
              onChange={change}
            />
          ))}
        </ul>
      )}
    </div>
  );
};

export default FeaturesSettings;
