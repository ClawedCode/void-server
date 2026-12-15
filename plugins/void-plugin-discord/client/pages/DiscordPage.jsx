import React, { useCallback, useState } from 'react';
import { Bot, Activity, Inbox, ShieldAlert, Gauge } from 'lucide-react';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { PageHeader, StatsCard, Tabs, Spinner } from '@void/components/ui';
import { connectionView, workerView } from '../lib/view.js';
import { usePluginApi } from '@void/contexts/PluginContext';
import { OverviewTab, ChannelsTab, BehaviourTab, AnnounceSection } from '../components/SettingsTabs.jsx';
import { PeopleTab, OutboxTab, ArchiveTab } from '../components/ActivityTabs.jsx';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'channels', label: 'Channels' },
  { id: 'behaviour', label: 'Behaviour' },
  { id: 'people', label: 'People' },
  { id: 'outbox', label: 'Outbox' },
  { id: 'archive', label: 'Archive' },
];

const TONE_BANNER = {
  success: 'banner-success',
  info: 'banner-info',
  warning: 'banner-warning',
  error: 'banner-danger',
};

const sumCodes = (counts, pattern) =>
  Object.entries(counts || {})
    .filter(([code]) => pattern.test(code))
    .reduce((n, [, c]) => n + c, 0);

export default function DiscordPage() {
  const { request } = usePluginApi();
  const [status, setStatus] = useState(null);
  const [tab, setTab] = useState('overview');

  const { refetch: refresh } = useVisibleRefetch(
    () =>
      request('/status').then(data => {
        if (data) setStatus(data);
      }),
    { intervalMs: 10_000 }
  );

  // Settings routes answer the saved settings; merge them in without waiting for the next poll
  const saveSettings = useCallback(
    async patch => {
      const result = await request('/settings', { method: 'PUT', body: patch });
      if (!result) return false;
      setStatus(prev => (prev ? { ...prev, settings: result.settings } : prev));
      refresh();
      return true;
    },
    [request, refresh]
  );

  const connection = connectionView(status?.connection);
  const worker = workerView(status?.worker);
  const counts = status?.counts24h;

  return (
    <div className="space-y-6" data-testid="discord-page">
      <PageHeader
        icon={Bot}
        title="Discord presence"
        description="A bot on your own Discord server. It sees only the channels you allowlist and is dry run until you go live."
      />

      <div
        className={`${TONE_BANNER[connection.tone]} rounded-lg p-4 space-y-1`}
        role="status"
        data-testid="discord-connection"
      >
        <div className="flex flex-wrap items-center gap-2">
          <strong data-testid="discord-connection-label">{connection.label}</strong>
          {status?.settings?.dryRun !== false ? (
            <span className="badge badge-info" data-testid="discord-mode-badge">
              Dry run
            </span>
          ) : (
            <span className="badge badge-danger" data-testid="discord-mode-badge">
              Live
            </span>
          )}
          <span className="text-sm" data-testid="discord-worker-status">
            · {worker.label}
          </span>
        </div>
        {connection.hint && <p className="text-sm">{connection.hint}</p>}
      </div>

      {!status ? (
        <Spinner center label="Loading Discord status" />
      ) : (
        <>
          <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
            <StatsCard
              label="Replies (24 h)"
              value={sumCodes(counts, /^(reply|unprompted)\.(sent|dry-run)$/)}
              icon={Activity}
              tone="success"
              testId="discord-stat-replies"
            />
            <StatsCard
              label="Blocked (24 h)"
              value={sumCodes(counts, /^(guard|policy|spam)\./)}
              icon={ShieldAlert}
              tone="error"
              testId="discord-stat-blocked"
            />
            <StatsCard
              label="Outbox"
              value={status.outboxCount}
              icon={Inbox}
              tone="info"
              hint={status.settings.dryRun ? 'Would-be messages' : 'Unused while live'}
              testId="discord-stat-outbox"
            />
            <StatsCard
              label="Global tokens"
              value={`${Math.floor(status.rate.global.tokens)} / ${status.rate.global.capacity}`}
              icon={Gauge}
              tone="primary"
              testId="discord-stat-rate"
            />
          </div>

          <Tabs tabs={TABS} value={tab} onChange={setTab} label="Discord sections" testId="discord-tabs" />

          {tab === 'overview' && <OverviewTab status={status} saveSettings={saveSettings} refresh={refresh} />}
          {tab === 'channels' && (
            <div className="space-y-6">
              <ChannelsTab settings={status.settings} saveSettings={saveSettings} />
              <AnnounceSection settings={status.settings} saveSettings={saveSettings} />
            </div>
          )}
          {tab === 'behaviour' && <BehaviourTab settings={status.settings} saveSettings={saveSettings} />}
          {tab === 'people' && <PeopleTab />}
          {tab === 'outbox' && <OutboxTab dryRun={status.settings.dryRun} onChange={refresh} />}
          {tab === 'archive' && <ArchiveTab storeText={status.settings.storeText} />}
        </>
      )}
    </div>
  );
}
